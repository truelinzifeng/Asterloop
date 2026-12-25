//! 星回 Asterloop 自身更新器（仅针对 truelinzifeng/Asterloop GitHub Releases）
//!
//! 安全边界与设计原则：
//! 1. 只认 `truelinzifeng/Asterloop` 公开 Release 中的 Windows x64 便携包及配套 Ed25519 签名清单；
//! 2. 严格使用 SemVer 比较星回自身版本（兼容 `-rc.N` 预发布），排除草稿、跳过同版本、拒绝降级；
//! 3. 所有下载、暂存、解压与回滚目录均位于同步目录之外（Windows `%LOCALAPPDATA%\Asterloop\updates`），绝不污染 `Syncthing/MaaFgo/`；
//! 4. 校验 Ed25519 清单签名 + ZIP/EXE SHA-256，校验失败不阻塞使用并清理脏文件；
//! 5. 仅在无任务运行、编队编辑器无未保存修改、且程序正常退出后通过外部独立脚本剥去外层目录整套替换，保留 `config/`、编队、草稿、截图及 Syncthing 标记，失败自动回滚。

use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use base64::Engine;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
#[cfg(windows)]
use log::error;
use log::{info, warn};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::utils::get_exe_directory;

pub const ASTERLOOP_REPO: &str = "truelinzifeng/Asterloop";
pub const ASTERLOOP_CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const ASTERLOOP_RELEASE_PUBLIC_KEY_B64: &str =
    "0kSv3HFyOYCrqcYWT/wT9vZ3Wb2nbDvjmas/85ljtes=";
pub const MANIFEST_FILENAME: &str = "asterloop-release-manifest.json";
pub const MANIFEST_SIG_FILENAME: &str = "asterloop-release-manifest.json.sig";

/// 整套替换时严格保留的用户数据、截图与 Syncthing 标记目录/文件（小写比较，兼容 Windows）
const PRESERVED_ROOT_ENTRIES: &[&str] = &[
    "config",
    "debug",
    "logs",
    "cache",
    "history",
    ".stfolder",
    ".stignore",
    ".stversions",
    ".ds_store",
];

static GUARD_HAS_RUNNING_TASKS: AtomicBool = AtomicBool::new(false);
static GUARD_BATTLE_EDITOR_DIRTY: AtomicBool = AtomicBool::new(false);
static RELAUNCH_ON_EXIT: AtomicBool = AtomicBool::new(false);
static CHECK_IN_FLIGHT: Mutex<bool> = Mutex::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsterloopUpdateSettings {
    #[serde(default = "default_true")]
    pub auto_update: bool,
}

fn default_true() -> bool {
    true
}

impl Default for AsterloopUpdateSettings {
    fn default() -> Self {
        Self { auto_update: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsterloopReleaseManifest {
    pub version: String,
    pub asset: String,
    pub sha256: String,
    pub size: u64,
    pub exe_sha256: String,
    #[serde(default)]
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedAsterloopUpdate {
    pub version: String,
    pub asset: String,
    pub zip_path: String,
    pub manifest_path: String,
    pub sig_path: String,
    pub sha256: String,
    pub exe_sha256: String,
    pub release_url: String,
    pub release_notes: String,
    pub published_at: String,
    pub staged_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsterloopUpdateStatus {
    pub current_version: String,
    pub repo: String,
    pub auto_update: bool,
    pub state: String, // "idle" | "checking" | "downloading" | "verifying" | "staged" | "up_to_date" | "error"
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub staged_version: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: Option<String>,
    pub published_at: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub error: Option<String>,
    pub staging_dir: String,
    pub can_apply_now: bool,
    pub block_reason: Option<String>,
    pub last_apply_note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    draft: bool,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GhReleaseAsset>,
}

/// 解析星回自身版本号（支持 `v1.2.0-rc.1` / `1.2.0-rc.1` / `1.2.0`）
pub fn parse_asterloop_version(raw: &str) -> Option<Version> {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix('v').or_else(|| trimmed.strip_prefix('V')).unwrap_or(trimmed);
    Version::parse(stripped).ok()
}

/// 判断远端版本是否严格高于本地版本（同版本与降级一律返回 false）
pub fn is_newer_asterloop_version(remote: &str, current: &str) -> bool {
    match (parse_asterloop_version(remote), parse_asterloop_version(current)) {
        (Some(r), Some(c)) => r > c,
        _ => false,
    }
}

/// 始终解析到同步目录之外的本机更新缓存目录
pub fn get_external_update_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            if !local_app_data.trim().is_empty() {
                return PathBuf::from(local_app_data).join("Asterloop").join("updates");
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home).join(".cache").join("asterloop").join("updates");
            }
        }
    }
    std::env::temp_dir().join("Asterloop-updates")
}

fn settings_path(base: &Path) -> PathBuf {
    base.join("settings.json")
}

fn staged_path(base: &Path) -> PathBuf {
    base.join("staged.json")
}

fn last_apply_path(base: &Path) -> PathBuf {
    base.join("last_apply_result.json")
}

fn load_settings(base: &Path) -> AsterloopUpdateSettings {
    let path = settings_path(base);
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings(base: &Path, settings: &AsterloopUpdateSettings) -> Result<(), String> {
    fs::create_dir_all(base).map_err(|e| format!("创建更新缓存目录失败: {e}"))?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(settings_path(base), json).map_err(|e| format!("写入更新设置失败: {e}"))
}

fn load_staged(base: &Path) -> Option<StagedAsterloopUpdate> {
    let raw = fs::read_to_string(staged_path(base)).ok()?;
    let staged: StagedAsterloopUpdate = serde_json::from_str(&raw).ok()?;
    if !Path::new(&staged.zip_path).is_file()
        || !Path::new(&staged.manifest_path).is_file()
        || !Path::new(&staged.sig_path).is_file()
    {
        return None;
    }
    // 若本地已升级到同版本或更高版本，自动清理过期暂存
    if !is_newer_asterloop_version(&staged.version, ASTERLOOP_CURRENT_VERSION) {
        let _ = fs::remove_file(staged_path(base));
        return None;
    }
    Some(staged)
}

fn load_last_apply_note(base: &Path) -> Option<String> {
    let raw = fs::read_to_string(last_apply_path(base)).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    val.get("message").and_then(|v| v.as_str()).map(ToString::to_string)
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("打开文件失败 {:?}: {e}", path))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 校验 Ed25519 签名清单，拒绝被篡改或格式非法的 manifest
pub fn verify_manifest_signature(
    manifest_bytes: &[u8],
    sig_b64: &str,
    pubkey_b64: &str,
) -> Result<AsterloopReleaseManifest, String> {
    let pub_raw = base64::engine::general_purpose::STANDARD
        .decode(pubkey_b64.trim())
        .map_err(|e| format!("公钥格式无效: {e}"))?;
    let pub_arr: [u8; 32] = pub_raw
        .try_into()
        .map_err(|_| "Ed25519 公钥长度必须为 32 字节".to_string())?;
    let verifying_key =
        VerifyingKey::from_bytes(&pub_arr).map_err(|e| format!("无法加载 Ed25519 公钥: {e}"))?;

    let sig_raw = base64::engine::general_purpose::STANDARD
        .decode(sig_b64.trim())
        .map_err(|e| format!("签名格式无效: {e}"))?;
    let sig_arr: [u8; 64] = sig_raw
        .try_into()
        .map_err(|_| "Ed25519 签名长度必须为 64 字节".to_string())?;
    let signature = Signature::from_bytes(&sig_arr);

    verifying_key
        .verify(manifest_bytes, &signature)
        .map_err(|_| "发布签名校验失败：更新包来源不受信任或文件已损坏".to_string())?;

    let manifest: AsterloopReleaseManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|e| format!("解析签名清单 JSON 失败: {e}"))?;

    if parse_asterloop_version(&manifest.version).is_none() {
        return Err(format!("签名清单版本号无效: {}", manifest.version));
    }
    if manifest.sha256.len() != 64 || manifest.exe_sha256.len() != 64 {
        return Err("签名清单缺少有效的 SHA-256 摘要".to_string());
    }
    Ok(manifest)
}

/// 校验便携包 ZIP 的文件大小、整体 SHA-256 及内部 `Asterloop.exe` SHA-256
pub fn verify_portable_zip(
    zip_path: &Path,
    manifest: &AsterloopReleaseManifest,
) -> Result<(), String> {
    let meta = fs::metadata(zip_path).map_err(|e| format!("无法读取更新包信息: {e}"))?;
    if meta.len() != manifest.size {
        return Err(format!(
            "更新包大小不匹配（期望 {} B，实际 {} B）",
            manifest.size,
            meta.len()
        ));
    }
    let actual_zip_sha = sha256_file(zip_path)?;
    if !actual_zip_sha.eq_ignore_ascii_case(&manifest.sha256) {
        return Err("更新包 SHA-256 校验失败，已放弃安装".to_string());
    }

    let file = fs::File::open(zip_path).map_err(|e| format!("无法打开更新包 ZIP: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("更新包 ZIP 损坏: {e}"))?;
    let mut found_exe_sha: Option<String> = None;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        let name = entry.name().replace('\\', "/");
        if name.eq_ignore_ascii_case("Asterloop/Asterloop.exe")
            || name.eq_ignore_ascii_case("Asterloop.exe")
        {
            let mut hasher = Sha256::new();
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = entry.read(&mut buf).map_err(|e| format!("读取 ZIP 内 exe 失败: {e}"))?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
            }
            found_exe_sha = Some(format!("{:x}", hasher.finalize()));
            break;
        }
    }
    let exe_sha = found_exe_sha.ok_or_else(|| "更新包内未找到 Asterloop.exe".to_string())?;
    if !exe_sha.eq_ignore_ascii_case(&manifest.exe_sha256) {
        return Err("更新包内 Asterloop.exe 哈希与签名清单不匹配".to_string());
    }
    Ok(())
}

fn is_preserved_root_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    PRESERVED_ROOT_ENTRIES.iter().any(|p| *p == lower)
}

fn move_path_or_copy_remove(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败 {:?}: {e}", parent))?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    // 跨卷时退化为复制后删除
    copy_recursive(src, dst)?;
    if src.is_dir() {
        fs::remove_dir_all(src).map_err(|e| format!("清理源目录失败 {:?}: {e}", src))?;
    } else {
        fs::remove_file(src).map_err(|e| format!("清理源文件失败 {:?}: {e}", src))?;
    }
    Ok(())
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        fs::create_dir_all(dst).map_err(|e| format!("创建目录失败 {:?}: {e}", dst))?;
        for entry in fs::read_dir(src).map_err(|e| format!("遍历目录失败 {:?}: {e}", src))? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败 {:?}: {e}", parent))?;
        }
        fs::copy(src, dst).map_err(|e| format!("复制文件失败 {:?} -> {:?}: {e}", src, dst))?;
    }
    Ok(())
}

/// 将已验签的星回便携包安全应用到目标扁平运行目录（剥去外层目录、保留用户数据、失败自动回滚）
///
/// 该函数同时用于隔离单测验收，并与 Windows 退出替换脚本保持一致语义。
pub fn apply_verified_package_to_dir(
    app_dir: &Path,
    zip_path: &Path,
    manifest_bytes: &[u8],
    sig_b64: &str,
    pubkey_b64: &str,
    current_version: &str,
    work_root: &Path,
) -> Result<String, String> {
    let manifest = verify_manifest_signature(manifest_bytes, sig_b64, pubkey_b64)?;
    if !is_newer_asterloop_version(&manifest.version, current_version) {
        return Ok("skipped_same_or_older".to_string());
    }
    verify_portable_zip(zip_path, &manifest)?;

    // 若目标目录里的 Asterloop.exe 已是目标版本（例如 Syncthing 已先同步），直接跳过避免并发覆写
    let target_exe = app_dir.join("Asterloop.exe");
    if target_exe.is_file() {
        if let Ok(cur_sha) = sha256_file(&target_exe) {
            if cur_sha.eq_ignore_ascii_case(&manifest.exe_sha256) {
                return Ok("skipped_already_same_binary".to_string());
            }
        }
    }

    let ts = chrono::Utc::now().timestamp_millis();
    let extract_dir = work_root.join(format!("extract-{}", ts));
    let rollback_dir = work_root.join(format!("rollback-{}", ts));
    fs::create_dir_all(&extract_dir).map_err(|e| format!("创建解压目录失败: {e}"))?;
    fs::create_dir_all(&rollback_dir).map_err(|e| format!("创建回滚目录失败: {e}"))?;

    // 1. 解压 ZIP 到同步区外临时目录
    {
        let file = fs::File::open(zip_path).map_err(|e| format!("打开更新包失败: {e}"))?;
        let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("解压失败: {e}"))?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            let out_rel = entry
                .enclosed_name()
                .ok_or_else(|| "更新包包含非法路径遍历条目".to_string())?
                .to_path_buf();
            let out_path = extract_dir.join(out_rel);
            if entry.is_dir() {
                fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                let mut dst = fs::File::create(&out_path).map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut dst).map_err(|e| e.to_string())?;
            }
        }
    }

    // 2. 剥去外层单目录（如 Asterloop/）
    let mut top_entries: Vec<PathBuf> = fs::read_dir(&extract_dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .collect();
    let payload_root = if top_entries.len() == 1 && top_entries[0].is_dir() {
        top_entries.remove(0)
    } else {
        extract_dir.clone()
    };
    if !payload_root.join("Asterloop.exe").is_file() {
        let _ = fs::remove_dir_all(&extract_dir);
        let _ = fs::remove_dir_all(&rollback_dir);
        return Err("解压后根目录缺少 Asterloop.exe，已中止替换".to_string());
    }

    // 3. 将旧运行文件移入外部回滚目录（严禁碰触 config/debug/logs/cache/history/.st*）
    let mut backed_up_names: Vec<String> = Vec::new();
    let mut applied_names: Vec<String> = Vec::new();

    let rollback = |backed_up: &[String], applied: &[String]| {
        for name in applied {
            if is_preserved_root_entry(name) {
                continue;
            }
            let p = app_dir.join(name);
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            } else if p.exists() {
                let _ = fs::remove_file(&p);
            }
        }
        for name in backed_up {
            let src = rollback_dir.join(name);
            let dst = app_dir.join(name);
            if src.exists() {
                let _ = move_path_or_copy_remove(&src, &dst);
            }
        }
    };

    let move_old_res: Result<(), String> = (|| {
        for entry in fs::read_dir(app_dir).map_err(|e| format!("读取应用目录失败: {e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            if is_preserved_root_entry(&name) {
                continue;
            }
            move_path_or_copy_remove(&entry.path(), &rollback_dir.join(&name))?;
            backed_up_names.push(name);
        }
        Ok(())
    })();

    if let Err(err) = move_old_res {
        rollback(&backed_up_names, &applied_names);
        let _ = fs::remove_dir_all(&extract_dir);
        return Err(format!("备份旧运行文件失败并已回滚: {err}"));
    }

    // 4. 移入新运行文件（跳过保留目录名，防止压缩包意外覆盖 config/）
    let mut new_names = HashSet::new();
    let apply_new_res: Result<(), String> = (|| {
        for entry in fs::read_dir(&payload_root).map_err(|e| format!("读取新版解压目录失败: {e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            if is_preserved_root_entry(&name) {
                continue;
            }
            move_path_or_copy_remove(&entry.path(), &app_dir.join(&name))?;
            applied_names.push(name.clone());
            new_names.insert(name);
        }
        let final_exe_sha = sha256_file(&app_dir.join("Asterloop.exe"))?;
        if !final_exe_sha.eq_ignore_ascii_case(&manifest.exe_sha256) {
            return Err("替换后 Asterloop.exe 校验不匹配".to_string());
        }
        Ok(())
    })();

    if let Err(err) = apply_new_res {
        rollback(&backed_up_names, &applied_names);
        let _ = fs::remove_dir_all(&extract_dir);
        return Err(format!("写入新版文件失败并已回滚: {err}"));
    }

    let _ = fs::remove_dir_all(&extract_dir);
    let _ = fs::remove_dir_all(&rollback_dir);
    Ok(format!("applied:{}", manifest.version))
}

/// 由前端在任务状态或编队脏状态变化时同步安全守卫
#[tauri::command]
pub fn set_asterloop_update_guards(has_running_tasks: bool, battle_editor_dirty: bool) {
    GUARD_HAS_RUNNING_TASKS.store(has_running_tasks, Ordering::SeqCst);
    GUARD_BATTLE_EDITOR_DIRTY.store(battle_editor_dirty, Ordering::SeqCst);
}

fn current_block_reason() -> Option<String> {
    if GUARD_HAS_RUNNING_TASKS.load(Ordering::SeqCst) {
        return Some("当前有任务正在运行，将在任务结束并退出程序后自动更新".to_string());
    }
    if GUARD_BATTLE_EDITOR_DIRTY.load(Ordering::SeqCst) {
        return Some("编队编辑器有未保存修改，请保存并退出程序后自动更新".to_string());
    }
    None
}

#[tauri::command]
pub fn get_asterloop_update_status() -> AsterloopUpdateStatus {
    let base = get_external_update_dir();
    let settings = load_settings(&base);
    let staged = load_staged(&base);
    let block_reason = current_block_reason();
    let last_apply_note = load_last_apply_note(&base);

    if let Some(st) = staged {
        AsterloopUpdateStatus {
            current_version: ASTERLOOP_CURRENT_VERSION.to_string(),
            repo: ASTERLOOP_REPO.to_string(),
            auto_update: settings.auto_update,
            state: "staged".to_string(),
            latest_version: Some(st.version.clone()),
            has_update: true,
            staged_version: Some(st.version),
            release_notes: Some(st.release_notes),
            release_url: Some(st.release_url),
            published_at: Some(st.published_at),
            downloaded_bytes: 0,
            total_bytes: 0,
            error: None,
            staging_dir: base.to_string_lossy().to_string(),
            can_apply_now: block_reason.is_none(),
            block_reason,
            last_apply_note,
        }
    } else {
        AsterloopUpdateStatus {
            current_version: ASTERLOOP_CURRENT_VERSION.to_string(),
            repo: ASTERLOOP_REPO.to_string(),
            auto_update: settings.auto_update,
            state: "idle".to_string(),
            latest_version: None,
            has_update: false,
            staged_version: None,
            release_notes: None,
            release_url: None,
            published_at: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            error: None,
            staging_dir: base.to_string_lossy().to_string(),
            can_apply_now: false,
            block_reason,
            last_apply_note,
        }
    }
}

#[tauri::command]
pub fn set_asterloop_auto_update(enabled: bool) -> Result<AsterloopUpdateStatus, String> {
    let base = get_external_update_dir();
    save_settings(&base, &AsterloopUpdateSettings { auto_update: enabled })?;
    Ok(get_asterloop_update_status())
}

#[tauri::command]
pub fn request_asterloop_relaunch_update() -> Result<(), String> {
    if let Some(reason) = current_block_reason() {
        return Err(reason);
    }
    let base = get_external_update_dir();
    if load_staged(&base).is_none() {
        return Err("当前没有已校验就绪的星回更新包".to_string());
    }
    RELAUNCH_ON_EXIT.store(true, Ordering::SeqCst);
    Ok(())
}

/// 检查 `truelinzifeng/Asterloop` GitHub Releases；若发现新版且 `download_if_found=true`，后台下载到同步区外并做 Ed25519 + SHA-256 校验
#[tauri::command]
pub async fn check_asterloop_update(download_if_found: bool) -> AsterloopUpdateStatus {
    let base = get_external_update_dir();
    let settings = load_settings(&base);
    let block_reason = current_block_reason();
    let last_apply_note = load_last_apply_note(&base);

    {
        let mut busy = CHECK_IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        if *busy {
            return get_asterloop_update_status();
        }
        *busy = true;
    }

    let result = check_and_stage_inner(&base, download_if_found).await;

    {
        let mut busy = CHECK_IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        *busy = false;
    }

    match result {
        Ok(mut status) => {
            status.auto_update = settings.auto_update;
            status.can_apply_now = status.staged_version.is_some() && block_reason.is_none();
            status.block_reason = block_reason;
            status.last_apply_note = last_apply_note;
            status
        }
        Err(err_msg) => {
            warn!("[asterloop-update] 检查或下载更新失败: {}", err_msg);
            let mut st = get_asterloop_update_status();
            if st.staged_version.is_none() {
                st.state = "error".to_string();
                st.error = Some(err_msg);
            }
            st
        }
    }
}

fn select_best_release(releases: &[GhRelease], current_ver: &str) -> Option<(Version, usize)> {
    let cur = parse_asterloop_version(current_ver)?;
    let mut best: Option<(Version, usize)> = None;
    for (idx, rel) in releases.iter().enumerate() {
        if rel.draft {
            continue;
        }
        let Some(ver) = parse_asterloop_version(&rel.tag_name) else {
            continue;
        };
        if ver <= cur {
            continue;
        }
        let has_zip = rel.assets.iter().any(|a| {
            a.name.starts_with("Asterloop-") && a.name.ends_with("-win-x86_64-portable.zip")
        });
        let has_manifest = rel.assets.iter().any(|a| a.name == MANIFEST_FILENAME);
        let has_sig = rel.assets.iter().any(|a| a.name == MANIFEST_SIG_FILENAME);
        if !has_zip || !has_manifest || !has_sig {
            continue;
        }
        if best.as_ref().map(|(bv, _)| &ver > bv).unwrap_or(true) {
            best = Some((ver, idx));
        }
    }
    best
}

async fn check_and_stage_inner(
    base: &Path,
    download_if_found: bool,
) -> Result<AsterloopUpdateStatus, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("Asterloop/{}", ASTERLOOP_CURRENT_VERSION))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let api_url = format!(
        "https://api.github.com/repos/{}/releases?per_page=15",
        ASTERLOOP_REPO
    );
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("连接 GitHub 检查星回更新失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub Releases 返回状态码 {}", resp.status()));
    }
    let releases: Vec<GhRelease> = resp
        .json()
        .await
        .map_err(|e| format!("解析星回版本列表失败: {e}"))?;

    let Some((best_ver, best_idx)) = select_best_release(&releases, ASTERLOOP_CURRENT_VERSION)
    else {
        return Ok(AsterloopUpdateStatus {
            current_version: ASTERLOOP_CURRENT_VERSION.to_string(),
            repo: ASTERLOOP_REPO.to_string(),
            auto_update: true,
            state: "up_to_date".to_string(),
            latest_version: Some(ASTERLOOP_CURRENT_VERSION.to_string()),
            has_update: false,
            staged_version: None,
            release_notes: None,
            release_url: None,
            published_at: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            error: None,
            staging_dir: base.to_string_lossy().to_string(),
            can_apply_now: false,
            block_reason: None,
            last_apply_note: None,
        });
    };

    let rel = &releases[best_idx];
    let ver_str = best_ver.to_string();
    let release_notes = rel.body.clone().unwrap_or_default();
    let release_url = rel
        .html_url
        .clone()
        .unwrap_or_else(|| format!("https://github.com/{}/releases/tag/{}", ASTERLOOP_REPO, rel.tag_name));
    let published_at = rel.published_at.clone().unwrap_or_default();

    // 若已暂存同版本且通过验签，直接复用
    if let Some(existing) = load_staged(base) {
        if existing.version == ver_str {
            return Ok(AsterloopUpdateStatus {
                current_version: ASTERLOOP_CURRENT_VERSION.to_string(),
                repo: ASTERLOOP_REPO.to_string(),
                auto_update: true,
                state: "staged".to_string(),
                latest_version: Some(ver_str.clone()),
                has_update: true,
                staged_version: Some(ver_str),
                release_notes: Some(existing.release_notes),
                release_url: Some(existing.release_url),
                published_at: Some(existing.published_at),
                downloaded_bytes: 0,
                total_bytes: 0,
                error: None,
                staging_dir: base.to_string_lossy().to_string(),
                can_apply_now: true,
                block_reason: None,
                last_apply_note: None,
            });
        }
    }

    if !download_if_found {
        return Ok(AsterloopUpdateStatus {
            current_version: ASTERLOOP_CURRENT_VERSION.to_string(),
            repo: ASTERLOOP_REPO.to_string(),
            auto_update: false,
            state: "idle".to_string(),
            latest_version: Some(ver_str),
            has_update: true,
            staged_version: None,
            release_notes: Some(release_notes),
            release_url: Some(release_url),
            published_at: Some(published_at),
            downloaded_bytes: 0,
            total_bytes: 0,
            error: None,
            staging_dir: base.to_string_lossy().to_string(),
            can_apply_now: false,
            block_reason: None,
            last_apply_note: None,
        });
    }

    let zip_asset = rel
        .assets
        .iter()
        .find(|a| a.name.starts_with("Asterloop-") && a.name.ends_with("-win-x86_64-portable.zip"))
        .ok_or_else(|| "Release 缺少 Windows x64 便携包".to_string())?;
    let manifest_asset = rel
        .assets
        .iter()
        .find(|a| a.name == MANIFEST_FILENAME)
        .ok_or_else(|| "Release 缺少签名清单文件".to_string())?;
    let sig_asset = rel
        .assets
        .iter()
        .find(|a| a.name == MANIFEST_SIG_FILENAME)
        .ok_or_else(|| "Release 缺少 Ed25519 签名文件".to_string())?;

    // 先拉取并校验签名清单（未通过签名绝不下载大包！）
    let manifest_bytes = client
        .get(&manifest_asset.browser_download_url)
        .send()
        .await
        .map_err(|e| format!("下载签名清单失败: {e}"))?
        .error_for_status()
        .map_err(|e| format!("下载签名清单状态异常: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("读取签名清单失败: {e}"))?;
    let sig_text = client
        .get(&sig_asset.browser_download_url)
        .send()
        .await
        .map_err(|e| format!("下载签名文件失败: {e}"))?
        .error_for_status()
        .map_err(|e| format!("下载签名文件状态异常: {e}"))?
        .text()
        .await
        .map_err(|e| format!("读取签名文件失败: {e}"))?;

    let manifest =
        verify_manifest_signature(&manifest_bytes, &sig_text, ASTERLOOP_RELEASE_PUBLIC_KEY_B64)?;
    if parse_asterloop_version(&manifest.version) != Some(best_ver.clone()) {
        return Err("签名清单版本号与 Release 标签不一致，已中止下载".to_string());
    }
    if manifest.asset != zip_asset.name {
        return Err("签名清单文件名与便携包不一致，已中止下载".to_string());
    }

    // 下载便携包到同步目录外的本机暂存目录
    let ver_dir = base.join(&ver_str);
    fs::create_dir_all(&ver_dir).map_err(|e| format!("创建版本暂存目录失败: {e}"))?;
    let tmp_zip = ver_dir.join(format!("{}.part", zip_asset.name));
    let final_zip = ver_dir.join(&zip_asset.name);
    let manifest_path = ver_dir.join(MANIFEST_FILENAME);
    let sig_path = ver_dir.join(MANIFEST_SIG_FILENAME);

    let dl_client = reqwest::Client::builder()
        .user_agent(format!("Asterloop/{}", ASTERLOOP_CURRENT_VERSION))
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("初始化下载客户端失败: {e}"))?;
    let mut dl_resp = dl_client
        .get(&zip_asset.browser_download_url)
        .send()
        .await
        .map_err(|e| format!("下载星回新版便携包失败: {e}"))?
        .error_for_status()
        .map_err(|e| format!("下载便携包返回错误: {e}"))?;

    {
        let mut out = fs::File::create(&tmp_zip).map_err(|e| format!("创建临时包失败: {e}"))?;
        while let Some(chunk) = dl_resp
            .chunk()
            .await
            .map_err(|e| format!("下载数据流中断: {e}"))?
        {
            out.write_all(&chunk).map_err(|e| format!("写入更新包失败: {e}"))?;
        }
        out.flush().map_err(|e| format!("刷新更新包写入失败: {e}"))?;
    }

    if let Err(err) = verify_portable_zip(&tmp_zip, &manifest) {
        let _ = fs::remove_file(&tmp_zip);
        return Err(err);
    }

    let _ = fs::remove_file(&final_zip);
    fs::rename(&tmp_zip, &final_zip).map_err(|e| format!("保存已校验更新包失败: {e}"))?;
    fs::write(&manifest_path, &manifest_bytes).map_err(|e| format!("保存清单失败: {e}"))?;
    fs::write(&sig_path, sig_text.as_bytes()).map_err(|e| format!("保存签名失败: {e}"))?;

    let staged = StagedAsterloopUpdate {
        version: ver_str.clone(),
        asset: manifest.asset,
        zip_path: final_zip.to_string_lossy().to_string(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        sig_path: sig_path.to_string_lossy().to_string(),
        sha256: manifest.sha256,
        exe_sha256: manifest.exe_sha256,
        release_url: release_url.clone(),
        release_notes: release_notes.clone(),
        published_at: published_at.clone(),
        staged_at: chrono::Utc::now().to_rfc3339(),
    };
    let staged_json = serde_json::to_string_pretty(&staged).map_err(|e| e.to_string())?;
    fs::write(staged_path(base), staged_json).map_err(|e| format!("记录待安装更新失败: {e}"))?;
    info!("[asterloop-update] 星回 {} 已下载并完成 Ed25519 与 SHA-256 校验，等待退出后替换", ver_str);

    Ok(AsterloopUpdateStatus {
        current_version: ASTERLOOP_CURRENT_VERSION.to_string(),
        repo: ASTERLOOP_REPO.to_string(),
        auto_update: true,
        state: "staged".to_string(),
        latest_version: Some(ver_str.clone()),
        has_update: true,
        staged_version: Some(ver_str),
        release_notes: Some(release_notes),
        release_url: Some(release_url),
        published_at: Some(published_at),
        downloaded_bytes: zip_asset.size,
        total_bytes: zip_asset.size,
        error: None,
        staging_dir: base.to_string_lossy().to_string(),
        can_apply_now: true,
        block_reason: None,
        last_apply_note: None,
    })
}

/// 在 `RunEvent::Exit` 中调用：当存在已验签待装更新、且无任务运行/无编辑器未保存修改时，
/// 在 Windows 上拉起外部独立 PowerShell 脚本，等待本进程彻底退出后再剥离外层目录整套替换（失败自动回滚）。
pub fn launch_deferred_update_on_exit() {
    if GUARD_HAS_RUNNING_TASKS.load(Ordering::SeqCst)
        || GUARD_BATTLE_EDITOR_DIRTY.load(Ordering::SeqCst)
    {
        info!("[asterloop-update] 退出时检测到任务或未保存编辑状态，跳过本次自动替换");
        return;
    }
    let base = get_external_update_dir();
    let Some(staged) = load_staged(&base) else {
        return;
    };

    // 退出前再次验签，防止本地暂存被篡改
    let Ok(manifest_bytes) = fs::read(&staged.manifest_path) else {
        return;
    };
    let Ok(sig_text) = fs::read_to_string(&staged.sig_path) else {
        return;
    };
    let Ok(manifest) =
        verify_manifest_signature(&manifest_bytes, &sig_text, ASTERLOOP_RELEASE_PUBLIC_KEY_B64)
    else {
        warn!("[asterloop-update] 退出前二次验签失败，放弃自动替换");
        return;
    };
    if verify_portable_zip(Path::new(&staged.zip_path), &manifest).is_err() {
        warn!("[asterloop-update] 退出前二次包哈希校验失败，放弃自动替换");
        return;
    }

    let Ok(app_dir) = get_exe_directory() else {
        return;
    };

    // 同版本跳过（防与 Syncthing 并发重复覆盖）
    let cur_exe = app_dir.join("Asterloop.exe");
    if cur_exe.is_file() {
        if let Ok(cur_sha) = sha256_file(&cur_exe) {
            if cur_sha.eq_ignore_ascii_case(&manifest.exe_sha256) {
                info!("[asterloop-update] 目标目录已是最新版本，跳过退出替换");
                let _ = fs::remove_file(staged_path(&base));
                return;
            }
        }
    }

    #[cfg(windows)]
    {
        let relaunch = RELAUNCH_ON_EXIT.load(Ordering::SeqCst);
        if let Err(err) = spawn_windows_exit_updater(
            &base,
            &app_dir,
            &staged,
            std::process::id(),
            relaunch,
        ) {
            error!("[asterloop-update] 启动退出更新脚本失败: {}", err);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (app_dir, staged);
        info!("[asterloop-update] 非 Windows 平台跳过便携包退出替换");
    }
}

#[cfg(windows)]
fn spawn_windows_exit_updater(
    base: &Path,
    app_dir: &Path,
    staged: &StagedAsterloopUpdate,
    parent_pid: u32,
    relaunch: bool,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const DETACHED_PROCESS: u32 = 0x00000008;

    let script_path = base.join("apply_asterloop_update.ps1");
    let script = r#"
param(
  [int]$ParentPid,
  [string]$AppDir,
  [string]$ZipPath,
  [string]$ExpectedExeSha,
  [string]$TargetVersion,
  [string]$WorkRoot,
  [string]$StagedFile,
  [string]$ResultFile,
  [int]$Relaunch
)
$ErrorActionPreference = 'Stop'
$lockFile = Join-Path $WorkRoot '.apply.lock'
$preserved = @('config','debug','logs','cache','history','.stfolder','.stignore','.stversions','.ds_store')

function Write-Result([string]$status, [string]$msg) {
  @{ status = $status; version = $TargetVersion; message = $msg; timestamp = (Get-Date).ToString('o') } |
    ConvertTo-Json | Set-Content -Path $ResultFile -Encoding UTF8
}

# 1. 等待主进程彻底退出释放文件句柄
for ($i = 0; $i -lt 60; $i++) {
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 500
}
Start-Sleep -Milliseconds 400

# 2. 互斥锁防止并发覆盖
if (Test-Path $lockFile) {
  $age = (Get-Date) - (Get-Item $lockFile).LastWriteTime
  if ($age.TotalMinutes -lt 5) { exit 0 }
}
Set-Content -Path $lockFile -Value "$PID" -Encoding UTF8

$ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$extractDir = Join-Path $WorkRoot "extract-$ts"
$rollbackDir = Join-Path $WorkRoot "rollback-$ts"
$backedUp = @()
$applied = @()

try {
  # 同版本跳过（兼容 Syncthing 并发同步）
  $exePath = Join-Path $AppDir 'Asterloop.exe'
  if (Test-Path $exePath) {
    $curSha = (Get-FileHash -Algorithm SHA256 -Path $exePath).Hash.ToLowerInvariant()
    if ($curSha -eq $ExpectedExeSha.ToLowerInvariant()) {
      Remove-Item -Path $StagedFile -Force -ErrorAction SilentlyContinue
      Write-Result 'skipped' "已是 $TargetVersion，无需重复替换"
      exit 0
    }
  }

  New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
  New-Item -ItemType Directory -Path $rollbackDir -Force | Out-Null
  Expand-Archive -Path $ZipPath -DestinationPath $extractDir -Force

  $topItems = @(Get-ChildItem -Path $extractDir -Force)
  $payloadRoot = if ($topItems.Count -eq 1 -and $topItems[0].PSIsContainer) { $topItems[0].FullName } else { $extractDir }
  if (-not (Test-Path (Join-Path $payloadRoot 'Asterloop.exe'))) {
    throw '解压后的更新包缺少 Asterloop.exe'
  }

  # 备份旧运行文件至同步区外（严格保留 config/debug/logs/cache/history/.st*）
  foreach ($item in Get-ChildItem -Path $AppDir -Force) {
    if ($preserved -contains $item.Name.ToLowerInvariant()) { continue }
    Move-Item -Path $item.FullName -Destination (Join-Path $rollbackDir $item.Name) -Force
    $backedUp += $item.Name
  }

  # 移入新版运行文件（整套资源 + agent-patches）
  foreach ($item in Get-ChildItem -Path $payloadRoot -Force) {
    if ($preserved -contains $item.Name.ToLowerInvariant()) { continue }
    Move-Item -Path $item.FullName -Destination (Join-Path $AppDir $item.Name) -Force
    $applied += $item.Name
  }

  $newSha = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $AppDir 'Asterloop.exe')).Hash.ToLowerInvariant()
  if ($newSha -ne $ExpectedExeSha.ToLowerInvariant()) {
    throw '替换后 Asterloop.exe 哈希校验不匹配'
  }

  Remove-Item -Path $StagedFile -Force -ErrorAction SilentlyContinue
  Remove-Item -Path $extractDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -Path $rollbackDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Result 'applied' "已成功更新至星回 $TargetVersion"

  if ($Relaunch -eq 1) {
    Start-Process -FilePath (Join-Path $AppDir 'Asterloop.exe') -WorkingDirectory $AppDir
  }
} catch {
  $errMsg = $_.Exception.Message
  foreach ($name in $applied) {
    if ($preserved -contains $name.ToLowerInvariant()) { continue }
    Remove-Item -Path (Join-Path $AppDir $name) -Recurse -Force -ErrorAction SilentlyContinue
  }
  foreach ($name in $backedUp) {
    $src = Join-Path $rollbackDir $name
    if (Test-Path $src) {
      Move-Item -Path $src -Destination (Join-Path $AppDir $name) -Force -ErrorAction SilentlyContinue
    }
  }
  Remove-Item -Path $extractDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Result 'rolled_back' "更新失败已自动回滚：$errMsg"
} finally {
  Remove-Item -Path $lockFile -Force -ErrorAction SilentlyContinue
}
"#;
    fs::write(&script_path, script.as_bytes()).map_err(|e| format!("写出更新脚本失败: {e}"))?;

    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
            &script_path.to_string_lossy(),
            "-ParentPid",
            &parent_pid.to_string(),
            "-AppDir",
            &app_dir.to_string_lossy(),
            "-ZipPath",
            &staged.zip_path,
            "-ExpectedExeSha",
            &staged.exe_sha256,
            "-TargetVersion",
            &staged.version,
            "-WorkRoot",
            &base.to_string_lossy(),
            "-StagedFile",
            &staged_path(base).to_string_lossy(),
            "-ResultFile",
            &last_apply_path(base).to_string_lossy(),
            "-Relaunch",
            if relaunch { "1" } else { "0" },
        ])
        .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
        .spawn()
        .map_err(|e| format!("启动 PowerShell 更新器失败: {e}"))?;

    info!(
        "[asterloop-update] 已派发独立退出更新进程（目标 {}，relaunch={}）",
        staged.version, relaunch
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use zip::write::SimpleFileOptions;

    fn make_signed_portable_zip(
        dir: &Path,
        version: &str,
        exe_bytes: &[u8],
        agent_bytes: &[u8],
        signing_key: &SigningKey,
    ) -> (PathBuf, Vec<u8>, String) {
        let zip_name = format!("Asterloop-v{}-win-x86_64-portable.zip", version);
        let zip_path = dir.join(&zip_name);
        {
            let f = fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("Asterloop/Asterloop.exe", opts).unwrap();
            zw.write_all(exe_bytes).unwrap();
            zw.start_file("Asterloop/interface.json", opts).unwrap();
            zw.write_all(br#"{"name":"MaaFgo","version":"v2.0.66"}"#).unwrap();
            zw.start_file("Asterloop/agent/custom/mxu_bond_rotation.py", opts).unwrap();
            zw.write_all(agent_bytes).unwrap();
            // 故意塞入一个 config/ 占位测试不会被覆盖
            zw.start_file("Asterloop/config/should_not_overwrite.txt", opts).unwrap();
            zw.write_all(b"ignore-me").unwrap();
            zw.finish().unwrap();
        }
        let zip_sha = sha256_file(&zip_path).unwrap();
        let zip_size = fs::metadata(&zip_path).unwrap().len();
        let exe_sha = format!("{:x}", Sha256::digest(exe_bytes));
        let manifest = AsterloopReleaseManifest {
            version: version.to_string(),
            asset: zip_name,
            sha256: zip_sha,
            size: zip_size,
            exe_sha256: exe_sha,
            published_at: "2026-12-26T00:00:00Z".to_string(),
        };
        let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
        let sig = signing_key.sign(&manifest_bytes);
        let sig_b64 = base64::engine::general_purpose::STANDARD.encode(sig.to_bytes());
        (zip_path, manifest_bytes, sig_b64)
    }

    #[test]
    fn semver_rc_comparison_and_filtering() {
        assert!(is_newer_asterloop_version("v1.2.0-rc.1", "1.1.0-rc.1"));
        assert!(is_newer_asterloop_version("1.2.0-rc.2", "1.2.0-rc.1"));
        assert!(is_newer_asterloop_version("1.2.0", "1.2.0-rc.1"));
        assert!(!is_newer_asterloop_version("v1.2.0-rc.1", "1.2.0-rc.1")); // 同版本跳过
        assert!(!is_newer_asterloop_version("v1.1.0-rc.1", "1.2.0-rc.1")); // 拒绝降级

        let releases = vec![
            GhRelease {
                tag_name: "v9.9.9".into(),
                draft: true,
                body: None,
                html_url: None,
                published_at: None,
                assets: vec![
                    GhReleaseAsset { name: "Asterloop-v9.9.9-win-x86_64-portable.zip".into(), browser_download_url: "u".into(), size: 1 },
                    GhReleaseAsset { name: MANIFEST_FILENAME.into(), browser_download_url: "u".into(), size: 1 },
                    GhReleaseAsset { name: MANIFEST_SIG_FILENAME.into(), browser_download_url: "u".into(), size: 1 },
                ],
            },
            GhRelease {
                tag_name: "v1.3.0-rc.1".into(),
                draft: false,
                body: Some("notes".into()),
                html_url: None,
                published_at: None,
                assets: vec![
                    GhReleaseAsset { name: "Asterloop-v1.3.0-rc.1-win-x86_64-portable.zip".into(), browser_download_url: "u".into(), size: 1 },
                    GhReleaseAsset { name: MANIFEST_FILENAME.into(), browser_download_url: "u".into(), size: 1 },
                    GhReleaseAsset { name: MANIFEST_SIG_FILENAME.into(), browser_download_url: "u".into(), size: 1 },
                ],
            },
        ];
        let picked = select_best_release(&releases, "1.2.0-rc.1").unwrap();
        assert_eq!(picked.0.to_string(), "1.3.0-rc.1");
    }

    #[test]
    fn isolated_portable_update_strips_wrapper_preserves_user_data_and_rejects_tamper() {
        let tmp = tempfile::tempdir().unwrap();
        let app_dir = tmp.path().join("MaaFgo");
        let work_dir = tmp.path().join("external-updates");
        fs::create_dir_all(app_dir.join("config/Battle")).unwrap();
        fs::create_dir_all(app_dir.join("config/BattleEditor/drafts")).unwrap();
        fs::create_dir_all(app_dir.join("debug/screencap")).unwrap();
        fs::create_dir_all(app_dir.join("agent/custom")).unwrap();
        fs::create_dir_all(&work_dir).unwrap();

        fs::write(app_dir.join("Asterloop.exe"), b"OLD-EXE-v1.1.0-rc.1").unwrap();
        fs::write(app_dir.join("agent/custom/mxu_bond_rotation.py"), b"# old agent").unwrap();
        fs::write(app_dir.join("config/mxu-MaaFgo.json"), b"{\"user\":\"ok\"}").unwrap();
        fs::write(app_dir.join("config/Battle/test.json"), b"{\"team\":{}}").unwrap();
        fs::write(app_dir.join("config/BattleEditor/drafts/d1.json"), b"{\"draft\":1}").unwrap();
        fs::write(app_dir.join("debug/screencap/bond_hit.png"), b"PNGDATA").unwrap();
        fs::write(app_dir.join(".stignore"), b"/cache\n").unwrap();

        let signing_key = SigningKey::from_bytes(&[7u8; 32]);
        let pub_b64 = base64::engine::general_purpose::STANDARD
            .encode(signing_key.verifying_key().to_bytes());

        let (zip_path, manifest_bytes, sig_b64) = make_signed_portable_zip(
            &work_dir,
            "1.2.0-rc.1",
            b"NEW-EXE-v1.2.0-rc.1",
            b"# new patched agent v1.2",
            &signing_key,
        );

        // 1. 篡改清单必须被 Ed25519 验签拒绝
        let mut bad_manifest = manifest_bytes.clone();
        bad_manifest.push(b' ');
        assert!(verify_manifest_signature(&bad_manifest, &sig_b64, &pub_b64).is_err());

        // 2. 正常更新：剥去 Asterloop/ 外层，更新 exe + agent，保留全部 config/drafts/screencap/.stignore
        let res = apply_verified_package_to_dir(
            &app_dir,
            &zip_path,
            &manifest_bytes,
            &sig_b64,
            &pub_b64,
            "1.1.0-rc.1",
            &work_dir,
        )
        .unwrap();
        assert_eq!(res, "applied:1.2.0-rc.1");
        assert!(!app_dir.join("Asterloop").exists(), "严禁残留嵌套 Asterloop/ 目录");
        assert_eq!(fs::read(app_dir.join("Asterloop.exe")).unwrap(), b"NEW-EXE-v1.2.0-rc.1");
        assert_eq!(
            fs::read(app_dir.join("agent/custom/mxu_bond_rotation.py")).unwrap(),
            b"# new patched agent v1.2"
        );
        assert_eq!(fs::read(app_dir.join("config/mxu-MaaFgo.json")).unwrap(), b"{\"user\":\"ok\"}");
        assert_eq!(fs::read(app_dir.join("config/Battle/test.json")).unwrap(), b"{\"team\":{}}");
        assert_eq!(
            fs::read(app_dir.join("config/BattleEditor/drafts/d1.json")).unwrap(),
            b"{\"draft\":1}"
        );
        assert_eq!(fs::read(app_dir.join("debug/screencap/bond_hit.png")).unwrap(), b"PNGDATA");
        assert_eq!(fs::read(app_dir.join(".stignore")).unwrap(), b"/cache\n");
        assert!(!app_dir.join("config/should_not_overwrite.txt").exists());

        // 3. 同二进制再次触发自动跳过（避免与 Syncthing 并发覆写）
        let skip_res = apply_verified_package_to_dir(
            &app_dir,
            &zip_path,
            &manifest_bytes,
            &sig_b64,
            &pub_b64,
            "1.1.0-rc.1",
            &work_dir,
        )
        .unwrap();
        assert_eq!(skip_res, "skipped_already_same_binary");
    }

    #[test]
    fn failed_apply_rolls_back_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        let app_dir = tmp.path().join("MaaFgo");
        let work_dir = tmp.path().join("external-updates");
        fs::create_dir_all(app_dir.join("config")).unwrap();
        fs::create_dir_all(&work_dir).unwrap();
        fs::write(app_dir.join("Asterloop.exe"), b"OLD-SAFE-EXE").unwrap();
        fs::write(app_dir.join("config/mxu-MaaFgo.json"), b"{\"keep\":true}").unwrap();

        // 构造一个缺少 Asterloop.exe 的坏包（即便签名正确也会在校验阶段拦截，确保零破坏）
        let signing_key = SigningKey::from_bytes(&[9u8; 32]);
        let pub_b64 = base64::engine::general_purpose::STANDARD
            .encode(signing_key.verifying_key().to_bytes());
        let bad_zip = work_dir.join("Asterloop-v1.2.0-rc.1-win-x86_64-portable.zip");
        {
            let f = fs::File::create(&bad_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            zw.start_file("Asterloop/README.md", SimpleFileOptions::default()).unwrap();
            zw.write_all(b"no exe").unwrap();
            zw.finish().unwrap();
        }
        let manifest = AsterloopReleaseManifest {
            version: "1.2.0-rc.1".into(),
            asset: "Asterloop-v1.2.0-rc.1-win-x86_64-portable.zip".into(),
            sha256: sha256_file(&bad_zip).unwrap(),
            size: fs::metadata(&bad_zip).unwrap().len(),
            exe_sha256: "0".repeat(64),
            published_at: "2026-12-26T00:00:00Z".into(),
        };
        let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
        let sig_b64 = base64::engine::general_purpose::STANDARD
            .encode(signing_key.sign(&manifest_bytes).to_bytes());

        let err = apply_verified_package_to_dir(
            &app_dir,
            &bad_zip,
            &manifest_bytes,
            &sig_b64,
            &pub_b64,
            "1.1.0-rc.1",
            &work_dir,
        )
        .unwrap_err();
        assert!(err.contains("Asterloop.exe"));
        assert_eq!(fs::read(app_dir.join("Asterloop.exe")).unwrap(), b"OLD-SAFE-EXE");
        assert_eq!(fs::read(app_dir.join("config/mxu-MaaFgo.json")).unwrap(), b"{\"keep\":true}");
    }
}
