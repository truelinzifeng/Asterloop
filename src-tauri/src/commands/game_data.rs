//! MaaFGO 真实在线游戏资料缓存与按需补图模块（Atlas Academy CN / JP）
//!
//! 职责与安全边界：
//! 1. 仅拉取公开结构化游戏资料（从者、礼装、御主礼装、道具与对应官方图标 URL），绝不上传本地文件、配置或截图；
//! 2. 严格按区服（`CN` / `JP`）隔离磁盘缓存至 `<data_dir>/config/cache/game_data/<REGION>/`；
//! 3. 仅按精确整数 ID + 区服匹配，严禁跨区服猜测或按名称/相近 ID 模糊映射；
//! 4. 所有写盘使用 `.tmp` 原子替换并先校验结构与图片魔数；网络失败、超时或返回异常数据时保留上次有效缓存，绝不破坏已有状态；
//! 5. 缺图按需拉取仅允许命中该区服已校验索引且 URL 位于 `https://static.atlasacademy.io/` 白名单内的真实条目，无效 ID（如 `94000010`）立即返回 `None`（404）且零外部请求。

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::utils::{get_app_data_dir, get_exe_directory};

static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

const ATLAS_API_BASE: &str = "https://api.atlasacademy.io";
const ATLAS_STATIC_PREFIX: &str = "https://static.atlasacademy.io/";
const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MIN_VALID_SERVANTS: usize = 100;
const MIN_VALID_EQUIPS: usize = 500;
const MIN_VALID_MYSTIC_CODES: usize = 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleCatalogItem {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_jp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_no: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rarity: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aliases: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameDataCounts {
    pub servants: usize,
    pub equips: usize,
    pub mystic_codes: usize,
    pub items: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleDisplayCatalog {
    pub loaded: bool,
    pub region: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub online_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub online_updated_at: Option<u64>,
    pub counts: GameDataCounts,
    pub servants: HashMap<String, BattleCatalogItem>,
    pub equips: HashMap<String, BattleCatalogItem>,
    pub mystic_codes: HashMap<String, BattleCatalogItem>,
    #[serde(default)]
    pub items: HashMap<String, BattleCatalogItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDataRefreshResult {
    /// "updated" | "up_to_date" | "offline_fallback"
    pub status: String,
    pub region: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
    pub counts: GameDataCounts,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedOnlineRegionCatalog {
    schema_version: u32,
    region: String,
    hash: String,
    updated_at: u64,
    servants: HashMap<String, BattleCatalogItem>,
    equips: HashMap<String, BattleCatalogItem>,
    mystic_codes: HashMap<String, BattleCatalogItem>,
    #[serde(default)]
    items: HashMap<String, BattleCatalogItem>,
}

pub fn normalize_region(region: Option<&str>) -> &'static str {
    match region.map(str::trim) {
        Some(r) if r.eq_ignore_ascii_case("JP") || r.contains("日服") => "JP",
        _ => "CN",
    }
}

fn is_offline_forced() -> bool {
    std::env::var("MXU_GAME_DATA_OFFLINE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn game_data_region_dir_in(base_dir: &Path, region: &str) -> PathBuf {
    base_dir
        .join("config")
        .join("cache")
        .join("game_data")
        .join(region)
}

fn is_dir_writable(dir: &Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let probe = dir.join(format!(".write_probe.{}.{}.tmp", std::process::id(), seq));
    let ok = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

fn resolve_writable_region_dir(
    portable_root: Option<&Path>,
    fallback_root: &Path,
    region: &str,
) -> PathBuf {
    // 优先使用便携目录（Windows 解压即用目录与隔离实验目录均存在可写 config/），
    // 若安装目录只读或不可写，自动回退至系统可写应用数据目录。
    if let Some(exe_dir) = portable_root {
        if exe_dir.join("config").is_dir() {
            let candidate = game_data_region_dir_in(exe_dir, region);
            if is_dir_writable(&candidate) {
                return candidate;
            }
        }
    }
    game_data_region_dir_in(fallback_root, region)
}

fn game_data_region_dir(region: &str) -> Result<PathBuf, String> {
    let exe_dir = get_exe_directory().ok();
    let data_dir = get_app_data_dir().or_else(|_| get_exe_directory())?;
    Ok(resolve_writable_region_dir(
        exe_dir.as_deref(),
        &data_dir,
        region,
    ))
}

fn read_json_file_lossy(path: &Path) -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()
}

fn is_allowed_atlas_image_url(url: &str) -> bool {
    url.starts_with(ATLAS_STATIC_PREFIX) && !url.contains("..") && url.len() < 512
}

pub fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

#[cfg(windows)]
fn replace_file_atomically(tmp: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    extern "system" {
        fn MoveFileExW(
            lpExistingFileName: *const u16,
            lpNewFileName: *const u16,
            dwFlags: u32,
        ) -> i32;
    }
    let src: Vec<u16> = tmp
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dst: Vec<u16> = target
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let ok = unsafe {
        MoveFileExW(
            src.as_ptr(),
            dst.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
fn replace_file_atomically(tmp: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::rename(tmp, target)
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("无效缓存目标路径 [{}]", target.display()))?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("创建缓存目录失败 [{}]: {e}", parent.display()))?;

    let base_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("cache");
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let tmp = parent.join(format!(
        ".{base_name}.tmp.{}.{}.{}",
        std::process::id(),
        seq,
        nanos
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("写入临时缓存失败 [{}]: {err}", tmp.display()));
    }

    if let Err(err) = replace_file_atomically(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("原子替换缓存文件失败 [{}]: {err}", target.display()));
    }
    Ok(())
}

fn load_cached_online_catalog(region_dir: &Path, expected_region: &str) -> Option<CachedOnlineRegionCatalog> {
    let path = region_dir.join("catalog.json");
    let raw = std::fs::read_to_string(&path).ok()?;
    let parsed: CachedOnlineRegionCatalog = serde_json::from_str(&raw).ok()?;
    if parsed.region != expected_region {
        return None;
    }
    if parsed.servants.len() < MIN_VALID_SERVANTS || parsed.equips.len() < MIN_VALID_EQUIPS {
        return None;
    }
    Some(parsed)
}

fn parse_atlas_basic_list(
    raw: &serde_json::Value,
    is_jp: bool,
    min_count: usize,
) -> Result<HashMap<String, BattleCatalogItem>, String> {
    let arr = raw
        .as_array()
        .ok_or_else(|| "上游数据格式错误：预期为数组".to_string())?;
    let mut out = HashMap::with_capacity(arr.len());
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
            continue;
        };
        if id <= 0 {
            continue;
        }
        let Some(name) = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let collection_no = item.get("collectionNo").and_then(|v| v.as_i64());
        let class_name = item
            .get("className")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let rarity = item
            .get("rarity")
            .and_then(|v| v.as_u64())
            .and_then(|n| u8::try_from(n).ok());
        let face_url = item
            .get("face")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|u| is_allowed_atlas_image_url(u))
            .map(ToString::to_string);
        out.insert(
            id.to_string(),
            BattleCatalogItem {
                name: name.to_string(),
                name_jp: if is_jp { Some(name.to_string()) } else { None },
                collection_no,
                class_name,
                rarity,
                aliases: None,
                face_url,
                source: Some("atlas_online".to_string()),
            },
        );
    }
    if out.len() < min_count {
        return Err(format!(
            "上游数据条目数不足（{} < {}），已拒绝覆盖本地缓存",
            out.len(),
            min_count
        ));
    }
    Ok(out)
}

fn parse_atlas_mystic_codes(
    raw: &serde_json::Value,
    is_jp: bool,
) -> Result<HashMap<String, BattleCatalogItem>, String> {
    let arr = raw
        .as_array()
        .ok_or_else(|| "御主礼装数据格式错误：预期为数组".to_string())?;
    let mut out = HashMap::with_capacity(arr.len());
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
            continue;
        };
        if id <= 0 {
            continue;
        }
        let Some(name) = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let face_url = item
            .get("extraAssets")
            .and_then(|ea| ea.get("item"))
            .and_then(|it| it.get("female").or_else(|| it.get("male")))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|u| is_allowed_atlas_image_url(u))
            .map(ToString::to_string);
        out.insert(
            id.to_string(),
            BattleCatalogItem {
                name: name.to_string(),
                name_jp: if is_jp { Some(name.to_string()) } else { None },
                collection_no: None,
                class_name: None,
                rarity: None,
                aliases: None,
                face_url,
                source: Some("atlas_online".to_string()),
            },
        );
    }
    if out.len() < MIN_VALID_MYSTIC_CODES {
        return Err(format!(
            "御主礼装数据条目数不足（{} < {}），已拒绝覆盖本地缓存",
            out.len(),
            MIN_VALID_MYSTIC_CODES
        ));
    }
    Ok(out)
}

fn parse_atlas_items(raw: &serde_json::Value, is_jp: bool) -> HashMap<String, BattleCatalogItem> {
    let mut out = HashMap::new();
    let Some(arr) = raw.as_array() else {
        return out;
    };
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
            continue;
        };
        if id <= 0 {
            continue;
        }
        let Some(name) = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let icon_url = item
            .get("icon")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|u| is_allowed_atlas_image_url(u))
            .map(ToString::to_string);
        out.insert(
            id.to_string(),
            BattleCatalogItem {
                name: name.to_string(),
                name_jp: if is_jp { Some(name.to_string()) } else { None },
                collection_no: None,
                class_name: None,
                rarity: None,
                aliases: None,
                face_url: icon_url,
                source: Some("atlas_online".to_string()),
            },
        );
    }
    out
}

fn build_http_client(timeout_secs: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(6))
        .user_agent("MaaFgo-MXU-GameData/1.0")
        .build()
        .map_err(|e| format!("创建网络客户端失败: {e}"))
}

fn fetch_json_url(client: &reqwest::blocking::Client, url: &str) -> Result<serde_json::Value, String> {
    let mut last_err = String::new();
    for attempt in 0..2 {
        match client.get(url).send() {
            Ok(resp) if resp.status().is_success() => match resp.json::<serde_json::Value>() {
                Ok(v) => return Ok(v),
                Err(e) => last_err = format!("解析游戏资料 JSON 失败 [{url}]: {e}"),
            },
            Ok(resp) => {
                last_err = format!("游戏资料接口返回异常状态 {} [{url}]", resp.status());
            }
            Err(e) => {
                last_err = format!("请求游戏资料失败 [{url}]: {e}");
            }
        }
        if attempt == 0 {
            std::thread::sleep(Duration::from_millis(500));
        }
    }
    Err(last_err)
}

/// 刷新指定区服（CN / JP）的在线游戏资料（Atlas Academy 公开静态导出接口）。
/// 若线上哈希未变化且非 force，跳过全量下载；若网络不可达或返回异常数据，保留既有缓存不损坏。
pub fn refresh_game_data_impl(
    region: Option<&str>,
    force: bool,
) -> Result<GameDataRefreshResult, String> {
    let reg = normalize_region(region);
    let region_dir = game_data_region_dir(reg)?;
    let existing = load_cached_online_catalog(&region_dir, reg);

    let fallback_result = |err_msg: String| -> GameDataRefreshResult {
        if let Some(ref c) = existing {
            GameDataRefreshResult {
                status: "offline_fallback".to_string(),
                region: reg.to_string(),
                source: "atlas_cache".to_string(),
                hash: Some(c.hash.clone()),
                updated_at: Some(c.updated_at),
                counts: GameDataCounts {
                    servants: c.servants.len(),
                    equips: c.equips.len(),
                    mystic_codes: c.mystic_codes.len(),
                    items: c.items.len(),
                },
                error: Some(err_msg),
            }
        } else {
            GameDataRefreshResult {
                status: "offline_fallback".to_string(),
                region: reg.to_string(),
                source: "local_bundled".to_string(),
                hash: None,
                updated_at: None,
                counts: GameDataCounts::default(),
                error: Some(err_msg),
            }
        }
    };

    if is_offline_forced() {
        return Ok(fallback_result("当前处于离线测试模式，已保留本地缓存".to_string()));
    }

    let client = match build_http_client(30) {
        Ok(c) => c,
        Err(e) => return Ok(fallback_result(e)),
    };

    let info_url = format!("{ATLAS_API_BASE}/info");
    let info_json = match fetch_json_url(&client, &info_url) {
        Ok(v) => v,
        Err(e) => return Ok(fallback_result(e)),
    };

    let Some(remote_hash) = info_json
        .get(reg)
        .and_then(|r| r.get("hash"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(fallback_result(format!("Atlas Academy 未返回 {reg} 区服版本哈希")));
    };

    if !force {
        if let Some(ref c) = existing {
            if c.hash == remote_hash {
                return Ok(GameDataRefreshResult {
                    status: "up_to_date".to_string(),
                    region: reg.to_string(),
                    source: "atlas_cache".to_string(),
                    hash: Some(c.hash.clone()),
                    updated_at: Some(c.updated_at),
                    counts: GameDataCounts {
                        servants: c.servants.len(),
                        equips: c.equips.len(),
                        mystic_codes: c.mystic_codes.len(),
                        items: c.items.len(),
                    },
                    error: None,
                });
            }
        }
    }

    let is_jp = reg == "JP";
    let svt_url = format!("{ATLAS_API_BASE}/export/{reg}/basic_servant.json");
    let eq_url = format!("{ATLAS_API_BASE}/export/{reg}/basic_equip.json");
    let mc_url = format!("{ATLAS_API_BASE}/export/{reg}/nice_mystic_code.json");
    let item_url = format!("{ATLAS_API_BASE}/export/{reg}/nice_item.json");

    let servants = match fetch_json_url(&client, &svt_url)
        .and_then(|v| parse_atlas_basic_list(&v, is_jp, MIN_VALID_SERVANTS))
    {
        Ok(m) => m,
        Err(e) => return Ok(fallback_result(e)),
    };
    let equips = match fetch_json_url(&client, &eq_url)
        .and_then(|v| parse_atlas_basic_list(&v, is_jp, MIN_VALID_EQUIPS))
    {
        Ok(m) => m,
        Err(e) => return Ok(fallback_result(e)),
    };
    let mystic_codes = match fetch_json_url(&client, &mc_url)
        .and_then(|v| parse_atlas_mystic_codes(&v, is_jp))
    {
        Ok(m) => m,
        Err(e) => return Ok(fallback_result(e)),
    };
    let items = fetch_json_url(&client, &item_url)
        .map(|v| parse_atlas_items(&v, is_jp))
        .unwrap_or_default();

    let updated_at = now_unix_secs();
    let counts = GameDataCounts {
        servants: servants.len(),
        equips: equips.len(),
        mystic_codes: mystic_codes.len(),
        items: items.len(),
    };

    let snapshot = CachedOnlineRegionCatalog {
        schema_version: 1,
        region: reg.to_string(),
        hash: remote_hash.to_string(),
        updated_at,
        servants,
        equips,
        mystic_codes,
        items,
    };

    let serialized = serde_json::to_vec(&snapshot)
        .map_err(|e| format!("序列化游戏资料缓存失败: {e}"))?;
    atomic_write_bytes(&region_dir.join("catalog.json"), &serialized)?;

    log::info!(
        "[game_data] 已刷新 {} 区服在线资料 (hash={}, servants={}, equips={}, mc={}, items={})",
        reg,
        remote_hash,
        counts.servants,
        counts.equips,
        counts.mystic_codes,
        counts.items
    );

    Ok(GameDataRefreshResult {
        status: "updated".to_string(),
        region: reg.to_string(),
        source: "atlas_online".to_string(),
        hash: Some(remote_hash.to_string()),
        updated_at: Some(updated_at),
        counts,
        error: None,
    })
}

/// 读取当前区服的游戏展示目录：
/// - 立即组合本地随包目录与当前区服已落盘的在线缓存（零网络阻塞）；
/// - 严格按区服隔离，绝不用日服条目替补国服未匹配条目，绝不猜测或编造名称。
pub fn get_battle_catalog_for_region(region: Option<&str>) -> Result<BattleDisplayCatalog, String> {
    let reg = normalize_region(region);
    let is_jp = reg == "JP";
    let exe_dir = get_exe_directory()?;
    let region_dir = game_data_region_dir(reg).ok();

    let catalog_path = exe_dir
        .join("agent")
        .join("battle_editor")
        .join("data")
        .join("catalog.json");
    let svt_cn_path = exe_dir
        .join("agent")
        .join("utils")
        .join("Chaldea")
        .join("servant_names_CN.json");
    let eq_cn_path = exe_dir
        .join("agent")
        .join("utils")
        .join("Chaldea")
        .join("equip_names_CN.json");

    let svt_cn: HashMap<String, String> = if is_jp {
        HashMap::new()
    } else {
        read_json_file_lossy(&svt_cn_path)
            .and_then(|v| v.as_object().cloned())
            .map(|obj| {
                obj.into_iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k, s.trim().to_string())))
                    .filter(|(_, s)| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };

    let eq_cn: HashMap<String, String> = if is_jp {
        HashMap::new()
    } else {
        read_json_file_lossy(&eq_cn_path)
            .and_then(|v| v.as_object().cloned())
            .map(|obj| {
                obj.into_iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k, s.trim().to_string())))
                    .filter(|(_, s)| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };

    let mut servants: HashMap<String, BattleCatalogItem> = HashMap::new();
    let mut equips: HashMap<String, BattleCatalogItem> = HashMap::new();
    let mut mystic_codes: HashMap<String, BattleCatalogItem> = HashMap::new();
    let mut items: HashMap<String, BattleCatalogItem> = HashMap::new();
    let mut local_loaded = false;

    if let Some(cat) = read_json_file_lossy(&catalog_path) {
        local_loaded = true;
        if let Some(arr) = cat.get("servants").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
                    continue;
                };
                let key = id.to_string();
                let name_jp = item
                    .get("nameJp")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let name_cat = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let chosen = if is_jp {
                    name_jp.clone().or(name_cat)
                } else {
                    // 国服仅采纳明确中文名，不把纯日服新从者静默猜成国服条目
                    svt_cn.get(&key).cloned().or(name_cat)
                };
                let Some(name) = chosen else {
                    continue;
                };
                let collection_no = item.get("collectionNo").and_then(|v| v.as_i64());
                let class_name = item
                    .get("className")
                    .or_else(|| item.get("class"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let rarity = item
                    .get("rarity")
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u8::try_from(n).ok());
                servants.insert(
                    key,
                    BattleCatalogItem {
                        name,
                        name_jp,
                        collection_no,
                        class_name,
                        rarity,
                        aliases: None,
                        face_url: None,
                        source: Some("local_bundled".to_string()),
                    },
                );
            }
        }
        if let Some(arr) = cat.get("equips").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
                    continue;
                };
                let key = id.to_string();
                let name_jp = item
                    .get("nameJp")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let name_cat = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let chosen = if is_jp {
                    name_jp.clone().or(name_cat)
                } else {
                    name_cat.or_else(|| eq_cn.get(&key).cloned())
                };
                let Some(name) = chosen else {
                    continue;
                };
                let collection_no = item.get("collectionNo").and_then(|v| v.as_i64());
                let rarity = item
                    .get("rarity")
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u8::try_from(n).ok());
                equips.insert(
                    key,
                    BattleCatalogItem {
                        name,
                        name_jp,
                        collection_no,
                        class_name: None,
                        rarity,
                        aliases: None,
                        face_url: None,
                        source: Some("local_bundled".to_string()),
                    },
                );
            }
        }
        if let Some(arr) = cat.get("mysticCodes").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
                    continue;
                };
                let key = id.to_string();
                let name_jp = item
                    .get("nameJp")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let name_cat = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let chosen = if is_jp {
                    name_jp.clone().or(name_cat)
                } else {
                    name_cat
                };
                let Some(name) = chosen else {
                    continue;
                };
                mystic_codes.insert(
                    key,
                    BattleCatalogItem {
                        name,
                        name_jp,
                        collection_no: None,
                        class_name: None,
                        rarity: None,
                        aliases: None,
                        face_url: None,
                        source: Some("local_bundled".to_string()),
                    },
                );
            }
        }
    }

    // 从 agent/custom/servant_list.json 补齐职阶、星级、别名与图鉴编号（本地离线也可完整筛选）
    let svt_list_path = exe_dir.join("agent").join("custom").join("servant_list.json");
    if let Some(svt_list) = read_json_file_lossy(&svt_list_path) {
        if let Some(arr) = svt_list.get("servants").and_then(|v| v.as_array()) {
            local_loaded = true;
            for item in arr {
                let id_str = item
                    .get("id")
                    .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())));
                let Some(key) = id_str.filter(|s| !s.trim().is_empty()) else {
                    continue;
                };
                let class_name = item
                    .get("class")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let rarity = item
                    .get("rarity")
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u8::try_from(n).ok());
                let collection_no = item.get("collection_no").and_then(|v| v.as_i64());
                let name_cn = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let name_jp = item
                    .get("name_jp")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let aliases: Option<Vec<String>> = item
                    .get("aliases")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| x.as_str().map(str::trim).filter(|s| !s.is_empty()).map(ToString::to_string))
                            .collect::<Vec<_>>()
                    })
                    .filter(|v| !v.is_empty());

                if let Some(existing) = servants.get_mut(&key) {
                    if existing.class_name.is_none() {
                        existing.class_name = class_name;
                    }
                    if existing.rarity.is_none() {
                        existing.rarity = rarity;
                    }
                    if existing.collection_no.is_none() {
                        existing.collection_no = collection_no;
                    }
                    if existing.name_jp.is_none() {
                        existing.name_jp = name_jp;
                    }
                    if existing.aliases.is_none() {
                        existing.aliases = aliases;
                    }
                } else if let Some(chosen_name) = if is_jp { name_jp.clone().or(name_cn) } else { name_cn } {
                    servants.insert(
                        key,
                        BattleCatalogItem {
                            name: chosen_name,
                            name_jp,
                            collection_no,
                            class_name,
                            rarity,
                            aliases,
                            face_url: None,
                            source: Some("local_bundled".to_string()),
                        },
                    );
                }
            }
        }
    }

    if !is_jp {
        for (k, v) in svt_cn {
            servants.entry(k).or_insert(BattleCatalogItem {
                name: v,
                name_jp: None,
                collection_no: None,
                class_name: None,
                rarity: None,
                aliases: None,
                face_url: None,
                source: Some("local_bundled".to_string()),
            });
        }
        for (k, v) in eq_cn {
            equips.entry(k).or_insert(BattleCatalogItem {
                name: v,
                name_jp: None,
                collection_no: None,
                class_name: None,
                rarity: None,
                aliases: None,
                face_url: None,
                source: Some("local_bundled".to_string()),
            });
        }
    }

    let online_cache = region_dir
        .as_deref()
        .and_then(|dir| load_cached_online_catalog(dir, reg));

    let mut online_hash = None;
    let mut online_updated_at = None;
    if let Some(cached) = online_cache {
        online_hash = Some(cached.hash);
        online_updated_at = Some(cached.updated_at);
        for (k, mut v) in cached.servants {
            if let Some(prev) = servants.get(&k) {
                if v.class_name.is_none() {
                    v.class_name = prev.class_name.clone();
                }
                if v.rarity.is_none() {
                    v.rarity = prev.rarity;
                }
                if v.collection_no.is_none() {
                    v.collection_no = prev.collection_no;
                }
                if v.name_jp.is_none() {
                    v.name_jp = prev.name_jp.clone();
                }
                if v.aliases.is_none() {
                    v.aliases = prev.aliases.clone();
                }
            }
            servants.insert(k, v);
        }
        for (k, v) in cached.equips {
            equips.insert(k, v);
        }
        for (k, v) in cached.mystic_codes {
            mystic_codes.insert(k, v);
        }
        for (k, v) in cached.items {
            items.insert(k, v);
        }
    }

    let counts = GameDataCounts {
        servants: servants.len(),
        equips: equips.len(),
        mystic_codes: mystic_codes.len(),
        items: items.len(),
    };

    let source = match (local_loaded, online_hash.is_some()) {
        (true, true) => "local+atlas_cache",
        (false, true) => "atlas_cache",
        (true, false) => "local_bundled",
        (false, false) => "unavailable",
    }
    .to_string();

    Ok(BattleDisplayCatalog {
        loaded: local_loaded || online_hash.is_some() || !servants.is_empty(),
        region: reg.to_string(),
        source,
        online_hash,
        online_updated_at,
        counts,
        servants,
        equips,
        mystic_codes,
        items,
    })
}

fn find_local_bundled_asset(exe_dir: &Path, kind: &str, id: &str, region: &str) -> Option<Vec<u8>> {
    let res_primary = if region == "JP" {
        exe_dir.join("resource").join("jp").join("image")
    } else {
        exe_dir.join("resource").join("cn").join("image")
    };
    let res_cn = exe_dir.join("resource").join("cn").join("image");
    let res_base = exe_dir.join("resource").join("base").join("image");

    let mut candidates: Vec<PathBuf> = Vec::new();

    match kind {
        "apple" => {
            let file = match id {
                "gold" => "apple_gold.png",
                "silver" => "apple_silver.png",
                "copper" => "apple_copper.png",
                "blue" => "apple_blue.png",
                _ => return None,
            };
            candidates.push(res_primary.join(file));
            candidates.push(res_cn.join(file));
            candidates.push(res_base.join(file));
        }
        "servant" => {
            let num: i64 = id.parse().ok()?;
            if num <= 0 {
                return None;
            }
            for suffix in ["0", "1", "2", ""] {
                let name = format!("f_{num}{suffix}.png");
                candidates.push(res_primary.join("servant_face").join(&name));
                candidates.push(res_cn.join("servant_face").join(&name));
                candidates.push(res_base.join("servant_face").join(&name));
            }
        }
        "equip" => {
            let num: i64 = id.parse().ok()?;
            if num <= 0 {
                return None;
            }
            for dir in ["team", "list"] {
                for suffix in ["0", ""] {
                    let name = format!("f_{num}{suffix}.png");
                    candidates.push(res_primary.join("EquipFaces").join(dir).join(&name));
                    candidates.push(res_cn.join("EquipFaces").join(dir).join(&name));
                    candidates.push(res_base.join("EquipFaces").join(dir).join(&name));
                }
            }
        }
        "mystic" => {
            let num: i64 = id.parse().ok()?;
            if num < 0 {
                return None;
            }
            let ed_mystic = exe_dir
                .join("agent")
                .join("battle_editor")
                .join("data")
                .join("media")
                .join("mystic");
            for candidate_num in [num + 2, num + 1, num] {
                if candidate_num <= 0 {
                    continue;
                }
                let name = format!("masterequip{candidate_num:05}.png");
                candidates.push(res_primary.join("MysticCodes").join(&name));
                candidates.push(res_cn.join("MysticCodes").join(&name));
                candidates.push(res_base.join("MysticCodes").join(&name));
                candidates.push(ed_mystic.join(&name));
            }
        }
        _ => return None,
    }

    for path in candidates {
        if path.is_file() {
            if let Ok(bytes) = std::fs::read(&path) {
                if detect_image_mime(&bytes).is_some() {
                    return Some(bytes);
                }
            }
        }
    }
    None
}

fn cached_image_path(region_dir: &Path, kind: &str, numeric_id: i64) -> PathBuf {
    region_dir
        .join("images")
        .join(kind)
        .join(format!("{numeric_id}.img"))
}

fn lookup_remote_image_url(region_dir: &Path, region: &str, kind: &str, key: &str) -> Option<String> {
    let cached = load_cached_online_catalog(region_dir, region)?;
    let item = match kind {
        "servant" => cached.servants.get(key),
        "equip" => cached.equips.get(key),
        "mystic" => cached.mystic_codes.get(key),
        "item" => cached.items.get(key),
        _ => None,
    }?;
    item.face_url
        .as_deref()
        .filter(|u| is_allowed_atlas_image_url(u))
        .map(ToString::to_string)
}

/// 解析 MaaFGO 图像资源（含来源标记）：
/// 1. 优先命中随包本地图片（`local_bundled`）；
/// 2. 其次命中当前区服磁盘缓存（`disk_cache`）；
/// 3. 仅当该 ID 在当前区服已校验在线索引中存在有效 `static.atlasacademy.io` 地址时，按需联网补图并原子落盘（`online_backfill`）；
/// 4. 未匹配 ID / 离线缺图返回 `None`（绝不猜测或捏造假图）。
pub fn resolve_maafgo_asset_with_source(
    kind: &str,
    local_only: bool,
    id: &str,
    region: Option<&str>,
) -> Option<(Vec<u8>, &'static str, &'static str)> {
    let reg = normalize_region(region);
    let exe_dir = get_exe_directory().ok()?;

    // 1. 本地随包图像
    if let Some(bytes) = find_local_bundled_asset(&exe_dir, kind, id, reg) {
        let mime = detect_image_mime(&bytes).unwrap_or("image/png");
        return Some((bytes, mime, "local_bundled"));
    }

    // 仅允许数字 ID 走磁盘缓存与按需联网补图（apple 等固定枚举仅用本地资源）
    if !matches!(kind, "servant" | "equip" | "mystic" | "item") {
        return None;
    }
    let numeric_id: i64 = id.parse().ok()?;
    if numeric_id <= 0 {
        return None;
    }
    let key = numeric_id.to_string();
    let region_dir = game_data_region_dir(reg).ok()?;
    let img_path = cached_image_path(&region_dir, kind, numeric_id);

    // 2. 区服隔离磁盘缓存
    if img_path.is_file() {
        if let Ok(bytes) = std::fs::read(&img_path) {
            if let Some(mime) = detect_image_mime(&bytes) {
                return Some((bytes, mime, "disk_cache"));
            }
        }
    }

    // 账号库不得根据持有情况联网补图。
    if local_only || is_offline_forced() {
        return None;
    }
    let remote_url = lookup_remote_image_url(&region_dir, reg, kind, &key)?;
    let client = build_http_client(10).ok()?;
    let resp = client.get(&remote_url).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().ok()?.to_vec();
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let mime = detect_image_mime(&bytes)?;
    let _ = atomic_write_bytes(&img_path, &bytes);
    log::info!(
        "[game_data] 已按需补图并缓存: region={} kind={} id={} bytes={}",
        reg,
        kind,
        numeric_id,
        bytes.len()
    );
    Some((bytes, mime, "online_backfill"))
}

#[tauri::command]
pub async fn refresh_game_data(
    region: Option<String>,
    force: Option<bool>,
) -> Result<GameDataRefreshResult, String> {
    let force_val = force.unwrap_or(false);
    tokio::task::spawn_blocking(move || refresh_game_data_impl(region.as_deref(), force_val))
        .await
        .map_err(|e| format!("刷新游戏资料任务异常: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_region_strictly() {
        assert_eq!(normalize_region(None), "CN");
        assert_eq!(normalize_region(Some("CN")), "CN");
        assert_eq!(normalize_region(Some("官服")), "CN");
        assert_eq!(normalize_region(Some("JP")), "JP");
        assert_eq!(normalize_region(Some("日服")), "JP");
    }

    #[test]
    fn validates_image_magic_and_url_allowlist() {
        assert_eq!(detect_image_mime(b"\x89PNG\r\n\x1a\nxxxx"), Some("image/png"));
        assert_eq!(detect_image_mime(b"\xff\xd8\xff\xe0xxxx"), Some("image/jpeg"));
        assert_eq!(detect_image_mime(b"RIFF1234WEBP"), Some("image/webp"));
        assert_eq!(detect_image_mime(b"<html>not an image</html>"), None);

        assert!(is_allowed_atlas_image_url(
            "https://static.atlasacademy.io/CN/Faces/f_900860090.png"
        ));
        assert!(!is_allowed_atlas_image_url("https://evil.example.com/a.png"));
        assert!(!is_allowed_atlas_image_url(
            "https://static.atlasacademy.io/CN/../etc/passwd"
        ));
    }

    #[test]
    fn rejects_truncated_or_corrupt_atlas_payloads() {
        let tiny = serde_json::json!([{"id": 1, "name": "test"}]);
        assert!(parse_atlas_basic_list(&tiny, false, MIN_VALID_SERVANTS).is_err());
        let non_arr = serde_json::json!({"error": "bad"});
        assert!(parse_atlas_basic_list(&non_arr, false, MIN_VALID_SERVANTS).is_err());
    }

    #[test]
    fn isolates_cn_and_jp_caches_and_preserves_valid_cache_on_corrupt_read() {
        let root = std::env::temp_dir().join(format!(
            "mxu-game-data-test-{}-{}",
            std::process::id(),
            now_unix_secs()
        ));
        let cn_dir = game_data_region_dir_in(&root, "CN");
        let jp_dir = game_data_region_dir_in(&root, "JP");

        let mut svts = HashMap::new();
        for i in 1..=120 {
            svts.insert(
                i.to_string(),
                BattleCatalogItem {
                    name: format!("国服从者{i}"),
                    name_jp: None,
                    collection_no: Some(i),
                    class_name: Some("saber".to_string()),
                    rarity: Some(5),
                    aliases: None,
                    face_url: Some(format!("https://static.atlasacademy.io/CN/Faces/f_{i}0.png")),
                    source: Some("atlas_online".to_string()),
                },
            );
        }
        let mut eqs = HashMap::new();
        for i in 1..=510 {
            eqs.insert(
                i.to_string(),
                BattleCatalogItem {
                    name: format!("国服礼装{i}"),
                    name_jp: None,
                    collection_no: Some(i),
                    class_name: None,
                    rarity: Some(5),
                    aliases: None,
                    face_url: Some(format!("https://static.atlasacademy.io/CN/Faces/f_{i}0.png")),
                    source: Some("atlas_online".to_string()),
                },
            );
        }
        let snap = CachedOnlineRegionCatalog {
            schema_version: 1,
            region: "CN".to_string(),
            hash: "abc123".to_string(),
            updated_at: 1700000000,
            servants: svts,
            equips: eqs,
            mystic_codes: HashMap::new(),
            items: HashMap::new(),
        };
        atomic_write_bytes(&cn_dir.join("catalog.json"), &serde_json::to_vec(&snap).unwrap())
            .unwrap();
        atomic_write_bytes(&jp_dir.join("catalog.json"), b"{corrupt json").unwrap();

        assert!(load_cached_online_catalog(&cn_dir, "CN").is_some());
        // Cross-region check must fail even if directory pointed at CN
        assert!(load_cached_online_catalog(&cn_dir, "JP").is_none());
        // Corrupt JP cache must return None cleanly
        assert!(load_cached_online_catalog(&jp_dir, "JP").is_none());
        // Invalid ID lookup returns None
        assert!(lookup_remote_image_url(&cn_dir, "CN", "equip", "94000010").is_none());
        assert!(lookup_remote_image_url(&cn_dir, "CN", "equip", "1").is_some());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn atomic_write_survives_concurrency_chinese_paths_and_failure_preserves_old() {
        let root = std::env::temp_dir().join(format!(
            "星回测试-atomic-{}-{}",
            std::process::id(),
            now_unix_secs()
        ));
        let target = root.join("国服资料").join("catalog.json");
        atomic_write_bytes(&target, br#"{"version":0,"ok":true}"#).unwrap();

        // 1. Concurrent multi-thread writes must never collide on temp names or leave corrupt JSON
        let mut handles = Vec::new();
        for i in 1..=12u32 {
            let p = target.clone();
            handles.push(std::thread::spawn(move || {
                let body = format!(r#"{{"version":{i},"ok":true,"label":"星回-{i}"}}"#);
                atomic_write_bytes(&p, body.as_bytes()).unwrap();
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let final_raw = std::fs::read_to_string(&target).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&final_raw).unwrap();
        assert_eq!(parsed.get("ok").and_then(|v| v.as_bool()), Some(true));
        // Ensure zero leaked .tmp files
        let leftovers: Vec<_> = std::fs::read_dir(target.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp."))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {:?}", leftovers);

        // 2. Replacement failure (target is a directory) must fail cleanly without leaving tmp files
        let dir_target = root.join("locked_dir_as_target");
        std::fs::create_dir_all(&dir_target).unwrap();
        assert!(atomic_write_bytes(&dir_target, b"should fail").is_err());

        // 3. Read-only portable install dir falls back to writable app-data dir
        let ro_install = root.join("只读安装目录");
        let fallback = root.join("可写数据目录");
        std::fs::create_dir_all(ro_install.join("config")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                ro_install.join("config"),
                std::fs::Permissions::from_mode(0o555),
            )
            .unwrap();
            let chosen = resolve_writable_region_dir(Some(&ro_install), &fallback, "CN");
            assert!(
                chosen.starts_with(&fallback),
                "expected fallback dir, got {}",
                chosen.display()
            );
            std::fs::set_permissions(
                ro_install.join("config"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
        }

        let _ = std::fs::remove_dir_all(&root);
    }
}
