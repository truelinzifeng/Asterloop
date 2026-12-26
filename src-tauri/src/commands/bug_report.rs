//! 星回 Asterloop 独立故障诊断与本地故障日志（`Asterloop-bug.log`）
//!
//! 设计要点：
//! - 存储于独立于程序目录、覆盖更新与 Syncthing 同步目录的本地可写路径：
//!   - Windows: `%LOCALAPPDATA%\Asterloop\diagnostics\`
//!   - macOS:   `~/Library/Application Support/Asterloop/diagnostics/`
//!   - Linux:   `$XDG_DATA_HOME/Asterloop/diagnostics/` 或 `~/.local/share/Asterloop/diagnostics/`
//!   - 测试隔离：环境变量 `ASTERLOOP_DIAGNOSTICS_DIR` 优先。
//! - 固定文件名 `Asterloop-bug.log`（UTF-8 纯文本持续追加，单文件 2 MiB 轮换、保留最多 3 份历史，总占用 <= 8 MiB），
//!   与普通运行流水日志完全分离，清理普通日志/清缓存/升级均不会删除。
//! - 由桌面后端统一写入与持久化状态索引（`bug-state.json`）：
//!   - 任务开始即落盘 `activeRun` 标记；运行中在内存保留最近关键轨迹并按里程碑/节流落盘；
//!   - 正常完成、主动停止、按羁绊规则停止均清除运行标记且绝不报错；
//!   - 下次启动发现遗留未结束 `activeRun` 且旧进程不在运行时，补记为「上次任务异常中断，原因未确认」并恢复未读红标，同一 `runId` 仅补记一次；
//!   - 写入失败绝不抛出阻塞战斗或引发递归报错，仅记录 `lastWriteError` 并通知前端提示「故障日志未能保存」。
//! - 所有落盘与导出内容统一经过脱敏过滤器，排除账号、UID、令牌、设备序列号、IP、用户名路径、完整配置与原始截图。

use chrono::{DateTime, Local, SecondsFormat};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use sysinfo::{Pid, System};
use tauri::Emitter;

pub const BUG_LOG_FILENAME: &str = "Asterloop-bug.log";
const STATE_FILENAME: &str = "bug-state.json";
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB per file
const MAX_LOG_ROTATIONS: usize = 3; // total <= 8 MiB
const MAX_INCIDENTS: usize = 60;
const MAX_TRAIL_STEPS: usize = 48;
const MAX_STAGE_TIMINGS: usize = 60;
const MAX_RECONCILED_RUNS: usize = 200;
const MIN_FLUSH_INTERVAL_MS: u64 = 3000;
const STALL_NON_SUPPORT_SECS: u64 = 120;
const STALL_NO_HEARTBEAT_SECS: u64 = 75;
const SAME_NODE_SPIN_THRESHOLD: u32 = 6;

const BOND_GOAL_REASONS: &[&str] = &["bond_max", "bond_nine", "bond_level", "bond_flame_capped"];
const CAPTURE_UNKNOWN_INIT: &str = "未知（尚未观测到取帧证据）";
const CAPTURE_OBSERVED: &str = "已观测到取帧/识别";
const CAPTURE_STALLED: &str = "取帧可能中断（长时间无识别回调）";

static EVENT_SEQ: AtomicU64 = AtomicU64::new(1);
static MANAGER: OnceLock<Mutex<BugReportManager>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StageTiming {
    pub stage: String,
    pub node: String,
    pub duration_ms: u64,
    pub retries: u32,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrailStep {
    pub timestamp: String,
    pub stage: String,
    pub node: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRunRecord {
    pub run_id: String,
    pub instance_id: String,
    pub pid: u32,
    pub app_version: String,
    pub root_task_id: Option<i64>,
    pub task_name: String,
    pub task_mode: String,
    pub target_battles: Option<u32>,
    pub completed_battles: u32,
    pub sanitized_settings: String,
    pub started_at: String,
    pub last_heartbeat_at: String,
    pub last_progress_at: String,
    pub last_success_node: Option<String>,
    pub waiting_node: Option<String>,
    pub waiting_for_support: bool,
    pub retries: u32,
    pub capture_status: String,
    pub manual_stop_requested: bool,
    pub bond_goal_stopped: bool,
    pub active_stall_event_id: Option<String>,
    #[serde(default)]
    pub original_failed_node: Option<String>,
    #[serde(default)]
    pub original_failure_stage: Option<String>,
    #[serde(default)]
    pub original_failure_reason: Option<String>,
    #[serde(default)]
    pub confirmed_stage: Option<String>,
    #[serde(default)]
    pub stage_timings: Vec<StageTiming>,
    pub trail: Vec<TrailStep>,
    #[serde(skip)]
    pub same_node_streak: u32,
    #[serde(skip)]
    pub last_node_seen: Option<String>,
    #[serde(skip)]
    pub last_recognition_mono: Option<Instant>,
    #[serde(skip)]
    pub started_mono: Option<Instant>,
    #[serde(skip)]
    pub last_heartbeat_mono: Option<Instant>,
    #[serde(skip)]
    pub last_progress_mono: Option<Instant>,
    #[serde(skip)]
    pub last_distinct_progress_mono: Option<Instant>,
    #[serde(skip)]
    pub last_flushed_mono: Option<Instant>,
    #[serde(skip)]
    pub current_stage_started_mono: Option<Instant>,
    #[serde(skip)]
    pub current_stage_name: Option<String>,
    #[serde(skip)]
    pub current_stage_node: Option<String>,
    #[serde(skip)]
    pub dirty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BugIncident {
    pub event_id: String,
    pub kind: String, // "error" | "interrupted" | "suspected_stall" | "needs_action"
    pub unread: bool,
    pub summary: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub occurrence_count: u32,
    pub app_version: String,
    pub run_id: String,
    pub task_name: String,
    pub task_mode: String,
    pub completed_battles: u32,
    pub target_battles: Option<u32>,
    pub sanitized_settings: String,
    pub last_success_node: String,
    pub waiting_node: String,
    pub current_status: String,
    pub elapsed_secs: u64,
    pub retries: u32,
    pub capture_status: String,
    pub error_code: String,
    pub error_summary: String,
    #[serde(default)]
    pub original_failed_node: Option<String>,
    #[serde(default)]
    pub original_failure_stage: Option<String>,
    #[serde(default)]
    pub original_failure_reason: Option<String>,
    #[serde(default)]
    pub confirmed_stage: Option<String>,
    #[serde(default)]
    pub stage_timings: Vec<StageTiming>,
    pub known_facts: Vec<String>,
    pub hypothesis: String,
    pub suggestion: String,
    pub recovered_at: Option<String>,
    pub trail: Vec<TrailStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedBugState {
    #[serde(default)]
    active_run: Option<ActiveRunRecord>,
    #[serde(default)]
    incidents: Vec<BugIncident>,
    #[serde(default)]
    reconciled_run_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BugReportSnapshot {
    pub unread_count: usize,
    pub incidents: Vec<BugIncident>,
    pub active_run: Option<ActiveRunRecord>,
    pub active_stage_label: Option<String>,
    pub diagnostics_dir: String,
    pub log_file_path: String,
    pub last_write_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportIncidentResult {
    pub event_id: String,
    pub file_name: String,
    pub file_path: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientBugEventInput {
    pub action: String, // "enrich_active_run" | "report_error" | "simulate_active_run" | "end_active_run"
    pub instance_id: Option<String>,
    pub run_id: Option<String>,
    pub task_name: Option<String>,
    pub task_mode: Option<String>,
    pub target_battles: Option<u32>,
    pub completed_battles: Option<u32>,
    pub sanitized_settings: Option<String>,
    pub last_success_node: Option<String>,
    pub waiting_node: Option<String>,
    pub waiting_for_support: Option<bool>,
    pub error_code: Option<String>,
    pub error_summary: Option<String>,
    pub suggestion: Option<String>,
    pub outcome: Option<String>,
    pub is_test_data: Option<bool>,
}

struct BugReportManager {
    dir: PathBuf,
    state: PersistedBugState,
    last_write_error: Option<String>,
    active_stage_label: Option<String>,
}

fn now_iso_tz() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}

fn next_event_id() -> String {
    let seq = EVENT_SEQ.fetch_add(1, Ordering::Relaxed);
    let ts = Local::now().format("%Y%m%d-%H%M%S");
    format!("BUG-{}-{:03}", ts, seq % 1000)
}

fn next_run_id() -> String {
    let seq = EVENT_SEQ.fetch_add(1, Ordering::Relaxed);
    let ts = Local::now().format("%Y%m%d%H%M%S");
    format!("RUN-{}-{}-{:03}", ts, std::process::id(), seq % 1000)
}

pub fn resolve_diagnostics_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("ASTERLOOP_DIAGNOSTICS_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let trimmed = local_app_data.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("Asterloop").join("diagnostics");
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join("Library")
                    .join("Application Support")
                    .join("Asterloop")
                    .join("diagnostics");
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("Asterloop").join("diagnostics");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join(".local")
                    .join("share")
                    .join("Asterloop")
                    .join("diagnostics");
            }
        }
    }
    std::env::temp_dir().join("Asterloop").join("diagnostics")
}

/// 严格脱敏：排除账号、UID、令牌、设备序列号、IP、用户名路径、长 base64 截图数据
pub fn sanitize_diagnostic_text(raw: &str) -> String {
    static RE_WIN_USER: OnceLock<Regex> = OnceLock::new();
    static RE_MAC_USER: OnceLock<Regex> = OnceLock::new();
    static RE_LINUX_USER: OnceLock<Regex> = OnceLock::new();
    static RE_IPV4_PORT: OnceLock<Regex> = OnceLock::new();
    static RE_ADB_EMU: OnceLock<Regex> = OnceLock::new();
    static RE_TOKEN: OnceLock<Regex> = OnceLock::new();
    static RE_SECRET_KV: OnceLock<Regex> = OnceLock::new();
    static RE_UID_KV: OnceLock<Regex> = OnceLock::new();
    static RE_BASE64_IMG: OnceLock<Regex> = OnceLock::new();

    let mut out = raw.to_string();

    let re_win = RE_WIN_USER
        .get_or_init(|| Regex::new(r"(?i)[A-Z]:\\Users\\[^\\\s/]+").unwrap());
    out = re_win.replace_all(&out, r"<USER_DIR>").into_owned();

    let re_mac = RE_MAC_USER.get_or_init(|| Regex::new(r"/Users/[^/\s\\]+").unwrap());
    out = re_mac.replace_all(&out, "<USER_DIR>").into_owned();

    let re_linux = RE_LINUX_USER.get_or_init(|| Regex::new(r"/home/[^/\s\\]+").unwrap());
    out = re_linux.replace_all(&out, "<USER_DIR>").into_owned();

    let re_ip = RE_IPV4_PORT
        .get_or_init(|| Regex::new(r"\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b").unwrap());
    out = re_ip.replace_all(&out, "<IP_REDACTED>").into_owned();

    let re_emu = RE_ADB_EMU
        .get_or_init(|| Regex::new(r"(?i)\b(?:emulator-\d+|adb[_-]?serial\s*[:=]\s*[^\s,;]+)\b").unwrap());
    out = re_emu.replace_all(&out, "<DEVICE_REDACTED>").into_owned();

    let re_tok = RE_TOKEN.get_or_init(|| {
        Regex::new(r"(?i)(?:ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._\-]{10,})").unwrap()
    });
    out = re_tok.replace_all(&out, "<SECRET_REDACTED>").into_owned();

    let re_kv = RE_SECRET_KV.get_or_init(|| {
        Regex::new(r"(?i)\b(token|password|passwd|secret|api[_-]?key|authorization|cookie)\s*[:=]\s*[^\s,;\}\]]+").unwrap()
    });
    out = re_kv.replace_all(&out, "$1=<SECRET_REDACTED>").into_owned();

    let re_uid = RE_UID_KV.get_or_init(|| {
        Regex::new(r"(?i)(uid|好友码|账号|account|user_?id)\s*[:=：]\s*[A-Za-z0-9_\-,]{5,}").unwrap()
    });
    out = re_uid.replace_all(&out, "$1=<UID_REDACTED>").into_owned();

    let re_b64 = RE_BASE64_IMG
        .get_or_init(|| Regex::new(r"data:image/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]{32,}").unwrap());
    out = re_b64.replace_all(&out, "<IMAGE_OMITTED>").into_owned();

    // 控制单行长度，防止超长堆栈或配置文本污染
    if out.len() > 2000 {
        let mut cut = 2000;
        while !out.is_char_boundary(cut) && cut > 0 {
            cut -= 1;
        }
        out.truncate(cut);
        out.push_str("…(已截断)");
    }
    out
}

/// 识别关键业务阶段：
/// - 满仓链路：关闭仓满 → 返回主界面 → 确认无弹窗 → 变还开始/完成 → 回关 → 助战 → 编队 → 开战
/// - 羁绊换人链路：结算识别 → 重进关卡 → 等待助战列表加载 → 查找指定助战 → 进入编队 → 读取羁绊与上限 → 候补检索 → 替换 → 复核礼装与COST → 提交回到确认页
fn classify_node_stage(node: &str) -> Option<&'static str> {
    if node == "终章-关闭从者仓满" || node == "终章-仓满交接" || node.contains("从者仓满") || node.contains("仓满整理") {
        return Some("关闭仓满");
    }
    if node == "回主界面" || node == "主界面判断-main-ui" || node == "主界面判断-返回" || node == "回主界面的指引" || node == "有弹窗返回" {
        return Some("返回主界面");
    }
    if node == "无弹窗" || node == "初始化完成" {
        return Some("确认无弹窗");
    }
    if node == "整理礼物盒完成" || node == "强化从者完成" {
        return Some("变还完成");
    }
    if node == "执行整理礼物盒" || node.contains("整理礼物盒") {
        return Some("变还开始");
    }
    if node == "地图导航" || node.contains("地图导航-") || node.contains("终章-核对地点") || node.contains("终章-重进上次执行") || node.contains("终章-进入副本") || node.contains("终章-第六关") {
        return Some("回关");
    }
    if node == "终章-助战确认" {
        return Some("助战");
    }
    if node == "羁绊换人-重进原关卡" || node == "羁绊换人-上次执行" || node == "羁绊换人-唯一关卡" {
        return Some("重进关卡");
    }
    if node == "羁绊换人-等待助战" {
        return Some("等待助战列表加载");
    }
    if node == "羁绊换人-调整编队" {
        return Some("进入编队");
    }
    if node.contains("羁绊换人-确认页打开详情") || node.contains("羁绊补齐-打开从者详情") {
        return Some("读取羁绊与上限");
    }
    if node == "自动编队-从者列表下滑查找" {
        return Some("候补检索");
    }
    if node == "自动编队-编队决定" {
        return Some("提交回到确认页");
    }
    if node == "Chaldea助战action" || node == "助战action" || node == "进本-选择助战" || node.contains("助战刷新") {
        return Some("查找指定助战");
    }
    if node.contains("队伍确认") || node.contains("编队") || node.contains("校验茶壶") {
        return Some("编队");
    }
    if node == "原生自动战斗入口" || node == "执行原生自动战斗" || node == "进本-战斗主界面已出现" {
        return Some("开战");
    }
    if node.contains("作战成功") || node.contains("连续出击_继续") || node == "星回-周回场次进度" || node.contains("羁绊结算") || node == "结算-羁绊满停止" {
        return Some("结算识别");
    }
    if node.contains("羁绊") {
        return Some("羁绊处理");
    }
    if node.contains("苹果") || node.contains("体力") {
        return Some("体力与苹果");
    }
    if node.contains("进本流程") || node.contains("执行进本") || node.contains("连续出击-进本轮询") {
        return Some("进本调度");
    }
    if node.contains("原生自动战斗_多次") {
        return Some("周回调度");
    }
    None
}

/// 仅将「真正处于指定助战查找/刷新」的节点视作正常助战等待。
/// 绝不把「羁绊换人-等待助战」等列表加载前过渡节点排除在卡顿监测之外。
fn is_support_wait_node(node: &str) -> bool {
    node == "Chaldea助战action" || node == "助战action" || node.contains("助战刷新")
}

/// 从节点回调 JSON 中提取明确的羁绊目标停止原因（严禁把 bond_check_unconfirmed 当作主动目标停机）
fn is_confirmed_bond_goal_stop(node: &str, parsed: &Value) -> bool {
    if node != "结算-羁绊满停止" {
        return false;
    }
    let reason = parsed
        .get("reco_details")
        .and_then(|r| r.get("detail"))
        .and_then(|d| d.get("reason"))
        .and_then(|v| v.as_str())
        .or_else(|| parsed.get("detail").and_then(|d| d.get("reason")).and_then(|v| v.as_str()));
    match reason {
        Some(r) => BOND_GOAL_REASONS.contains(&r),
        None => false,
    }
}

fn friendly_running_stage_label(node: &str, stage: Option<&str>) -> Option<&'static str> {
    match node {
        "回主界面" | "主界面判断-main-ui" | "主界面判断-返回" => Some("正在返回主界面"),
        "执行整理礼物盒" => Some("正在出售种火"),
        "地图导航" | "终章-核对地点" | "终章-重进上次执行" => Some("正在返回关卡"),
        "羁绊换人-重进原关卡" | "羁绊换人-上次执行" | "羁绊换人-唯一关卡" => Some("正在重进关卡"),
        "羁绊换人-等待助战" => Some("正在等待助战列表"),
        "Chaldea助战action" | "助战action" => Some("正在查找指定助战"),
        "羁绊换人-调整编队" => Some("正在核对后排"),
        "自动编队-从者列表下滑查找" => Some("正在查找候补"),
        "自动编队-编队决定" => Some("正在提交编队"),
        "原生自动战斗入口" | "执行原生自动战斗" => None,
        _ => match stage {
            Some("读取羁绊与上限") => Some("正在核对后排"),
            Some("候补检索") => Some("正在查找候补"),
            Some("替换") => Some("正在替换候补"),
            Some("复核礼装与COST") => Some("正在复核礼装与COST"),
            _ => None,
        },
    }
}

fn is_recognition_frame_event(msg: &str) -> bool {
    matches!(
        msg,
        "Node.Recognition.Succeeded"
            | "Node.Recognition.Failed"
            | "Node.RecognitionNode.Succeeded"
            | "Node.RecognitionNode.Failed"
    )
}

fn is_wrapper_failure_node(node: &str) -> bool {
    matches!(
        node,
        "原生自动战斗-失败出口"
            | "终章-仓满交接"
            | "终章"
            | "芥雏子学姐连续代打"
            | "通用战斗调度"
            | "原生自动战斗_多次入口"
            | "原生自动战斗_多次_第一场"
            | "原生自动战斗_多次_下一场"
            | "原生自动战斗_多次_最后一场"
    )
}

fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true);
    sys.process(Pid::from_u32(pid)).is_some()
}

fn infer_task_mode(entry: &str) -> &'static str {
    match entry {
        "终章" => "finale",
        "芥雏子学姐连续代打" | "原生自动战斗_多次入口" => "normal",
        "整理礼物盒" => "lottery",
        "搓丸子" | "免费友情10连" => "fp_ce",
        _ => "other",
    }
}

fn task_mode_label(mode: &str) -> &'static str {
    match mode {
        "finale" => "柱子战（终章）",
        "normal" => "普通重复刷取",
        "lottery" => "无限池 / 整理礼物盒",
        "fp_ce" => "友情与搓丸子",
        "custom" => "已添加功能",
        _ => "任务",
    }
}

fn extract_target_battles_from_override(raw: &str) -> Option<u32> {
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let layers: Vec<&Value> = match &parsed {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(_) => vec![&parsed],
        _ => return None,
    };
    let mut found = None;
    for layer in layers {
        if let Some(node) = layer.get("原生自动战斗_多次入口") {
            if let Some(bc) = node.get("attach").and_then(|a| a.get("battle_count")) {
                if let Some(n) = bc.as_u64() {
                    found = Some(n as u32);
                } else if let Some(s) = bc.as_str().and_then(|s| s.trim().parse::<u32>().ok()) {
                    found = Some(s);
                }
            }
        }
    }
    found
}

fn extract_sanitized_settings_summary(entry: &str, raw: &str) -> String {
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return format!("入口={}", sanitize_diagnostic_text(entry));
    };
    let layers: Vec<&Value> = match &parsed {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(_) => vec![&parsed],
        _ => return format!("入口={}", sanitize_diagnostic_text(entry)),
    };
    let mut sell_mode = None::<String>;
    let mut sell_stars: Vec<&str> = Vec::new();
    let mut ten_plus = None::<String>;
    let mut nine_action = None::<String>;
    let mut map_target = None::<String>;
    let mut support_fallback = None::<bool>;

    for layer in layers {
        if let Some(n) = layer.get("终章-仓满整理") {
            if n.get("enabled").and_then(|v| v.as_bool()) == Some(true) {
                if let Some(m) = n.get("attach").and_then(|a| a.get("mode")).and_then(|v| v.as_str()) {
                    sell_mode = Some(m.to_string());
                }
            } else if n.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                sell_mode = Some("off".to_string());
            }
        }
        if let Some(a) = layer.get("执行整理礼物盒").and_then(|n| n.get("attach")) {
            sell_stars.clear();
            if a.get("sell3").and_then(|v| v.as_bool()) == Some(true) {
                sell_stars.push("3★");
            }
            if a.get("sell4").and_then(|v| v.as_bool()) == Some(true) {
                sell_stars.push("4★");
            }
            if a.get("sell5").and_then(|v| v.as_bool()) == Some(true) {
                sell_stars.push("5★");
            }
        }
        if let Some(a) = layer.get("原生自动战斗_多次入口").and_then(|n| n.get("attach")) {
            if let Some(v) = a.get("bond_ten_plus_action").and_then(|x| x.as_str()) {
                ten_plus = Some(v.to_string());
            }
            if let Some(v) = a.get("bond_nine_action").and_then(|x| x.as_str()) {
                nine_action = Some(v.to_string());
            }
        }
        if let Some(t) = layer
            .get("终章-地名中心")
            .and_then(|n| n.get("attach"))
            .and_then(|a| a.get("target"))
            .and_then(|v| v.as_str())
        {
            if !t.trim().is_empty() {
                map_target = Some(t.trim().to_string());
            }
        }
        for sup in ["Chaldea助战action", "助战action"] {
            if let Some(fb) = layer
                .get(sup)
                .and_then(|n| n.get("attach"))
                .and_then(|a| a.get("fallback_after_refresh"))
                .and_then(|v| v.as_bool())
            {
                support_fallback = Some(fb);
            }
        }
    }

    let mut parts = vec![format!("入口={}", sanitize_diagnostic_text(entry))];
    if let Some(m) = sell_mode {
        if m == "sell" {
            let stars = if sell_stars.is_empty() {
                "未勾选".to_string()
            } else {
                sell_stars.join("/")
            };
            parts.push(format!("满仓=变还({})", stars));
        } else {
            parts.push(format!("满仓={}", m));
        }
    }
    if let Some(t) = map_target {
        parts.push(format!("目标地点={}", sanitize_diagnostic_text(&t)));
    }
    if let Some(tp) = ten_plus {
        parts.push(format!("10+羁绊={}", tp));
    }
    if let Some(na) = nine_action {
        parts.push(format!("9级羁绊={}", na));
    }
    if let Some(fb) = support_fallback {
        parts.push(format!("助战兜底={}", if fb { "开" } else { "关" }));
    }
    parts.join(" | ")
}

fn format_progress(completed: u32, target: Option<u32>) -> String {
    match target {
        Some(t) if t > 0 => format!("{}/{}", completed, t),
        _ if completed > 0 => format!("已完成 {} 场", completed),
        _ => "未记录场数".to_string(),
    }
}

fn format_incident_log_entry(inc: &BugIncident, is_export: bool, is_test_data: bool) -> String {
    let mut lines: Vec<String> = Vec::new();
    if is_export {
        lines.push("================================================================".to_string());
        if is_test_data {
            lines.push("【测试数据样例】星回 Asterloop 单次故障导出报告（脱敏）".to_string());
        } else {
            lines.push("星回 Asterloop 单次故障导出报告（已自动脱敏，可直接发给开发者排查）".to_string());
        }
        lines.push("================================================================".to_string());
    }
    lines.push(format!(
        "[{}] [{}] 摘要：{}",
        inc.event_id,
        inc.last_seen_at,
        sanitize_diagnostic_text(&inc.summary)
    ));
    lines.push(format!(
        "  版本: v{} | 运行编号: {} | 任务: {} ({}) | 场数: {} | 出现次数: {} (首次 {} / 最近 {})",
        inc.app_version,
        inc.run_id,
        sanitize_diagnostic_text(&inc.task_name),
        task_mode_label(&inc.task_mode),
        format_progress(inc.completed_battles, inc.target_battles),
        inc.occurrence_count,
        inc.first_seen_at,
        inc.last_seen_at,
    ));
    lines.push(format!(
        "  脱敏设置: {}",
        sanitize_diagnostic_text(&inc.sanitized_settings)
    ));
    lines.push(format!(
        "  最后成功步骤: {} | 正在等待/失败节点: {} | 原始失败节点: {} | 当前状态: {}",
        sanitize_diagnostic_text(&inc.last_success_node),
        sanitize_diagnostic_text(&inc.waiting_node),
        sanitize_diagnostic_text(inc.original_failed_node.as_deref().unwrap_or("未单独记录")),
        sanitize_diagnostic_text(&inc.current_status),
    ));
    lines.push(format!(
        "  耗时: {}s | 重试: {} | 取帧状态: {} | 错误码: {}",
        inc.elapsed_secs,
        inc.retries,
        sanitize_diagnostic_text(&inc.capture_status),
        sanitize_diagnostic_text(&inc.error_code),
    ));
    lines.push(format!(
        "  脱敏异常摘要: {}",
        sanitize_diagnostic_text(&inc.error_summary)
    ));
    if !inc.stage_timings.is_empty() {
        lines.push("  【分段耗时与重试】".to_string());
        for st in &inc.stage_timings {
            lines.push(format!(
                "    - [{}] {} | {}ms | 重试 {} | {}",
                sanitize_diagnostic_text(&st.stage),
                sanitize_diagnostic_text(&st.node),
                st.duration_ms,
                st.retries,
                sanitize_diagnostic_text(&st.detail)
            ));
        }
    }
    lines.push("  【已知事实】".to_string());
    for fact in &inc.known_facts {
        lines.push(format!("    - {}", sanitize_diagnostic_text(fact)));
    }
    lines.push(format!(
        "  【可能原因/推测】: {}",
        sanitize_diagnostic_text(&inc.hypothesis)
    ));
    lines.push(format!(
        "  【建议操作】: {}",
        sanitize_diagnostic_text(&inc.suggestion)
    ));
    if let Some(rec) = &inc.recovered_at {
        lines.push(format!("  【后续恢复】: 已于 {} 观测到继续推进。", rec));
    }
    if !inc.trail.is_empty() {
        lines.push("  【关键步骤轨迹（按时间）】".to_string());
        for step in &inc.trail {
            lines.push(format!(
                "    - [{}] [{}] {} ({}) {}",
                step.timestamp,
                sanitize_diagnostic_text(&step.stage),
                sanitize_diagnostic_text(&step.node),
                step.status,
                sanitize_diagnostic_text(&step.detail)
            ));
        }
    }
    lines.push("----------------------------------------------------------------".to_string());
    lines.join("\n") + "\n"
}

impl BugReportManager {
    fn new_in_dir(dir: PathBuf) -> Self {
        let mut mgr = Self {
            dir,
            state: PersistedBugState::default(),
            last_write_error: None,
            active_stage_label: None,
        };
        mgr.load_state();
        mgr
    }

    fn state_path(&self) -> PathBuf {
        self.dir.join(STATE_FILENAME)
    }

    fn log_path(&self) -> PathBuf {
        self.dir.join(BUG_LOG_FILENAME)
    }

    fn load_state(&mut self) {
        let path = self.state_path();
        if !path.exists() {
            return;
        }
        match fs::read_to_string(&path) {
            Ok(raw) => {
                if let Ok(parsed) = serde_json::from_str::<PersistedBugState>(&raw) {
                    self.state = parsed;
                }
            }
            Err(_) => {
                // 不阻塞启动
            }
        }
    }

    fn persist_state(&mut self) {
        if let Err(err) = fs::create_dir_all(&self.dir) {
            self.last_write_error = Some(format!("创建诊断目录失败: {}", sanitize_diagnostic_text(&err.to_string())));
            return;
        }
        let Ok(json) = serde_json::to_string_pretty(&self.state) else {
            return;
        };
        let target = self.state_path();
        let tmp = self.dir.join(format!("{}.{}.tmp", STATE_FILENAME, std::process::id()));
        if let Err(err) = fs::write(&tmp, json.as_bytes()) {
            self.last_write_error = Some(format!("写入故障状态失败: {}", sanitize_diagnostic_text(&err.to_string())));
            return;
        }
        if let Err(err) = fs::rename(&tmp, &target) {
            // Windows 覆盖已存在目标时 fallback
            let _ = fs::remove_file(&target);
            if let Err(err2) = fs::rename(&tmp, &target) {
                let _ = fs::remove_file(&tmp);
                self.last_write_error = Some(format!(
                    "提交故障状态失败: {} / {}",
                    sanitize_diagnostic_text(&err.to_string()),
                    sanitize_diagnostic_text(&err2.to_string())
                ));
                return;
            }
        }
        self.last_write_error = None;
    }

    fn rotate_log_if_needed(&mut self) {
        let log_path = self.log_path();
        let Ok(meta) = fs::metadata(&log_path) else {
            return;
        };
        if meta.len() < MAX_LOG_BYTES {
            return;
        }
        // 轮换 Asterloop-bug.log.(N-1) -> .N，超出上限删除最旧
        for idx in (1..=MAX_LOG_ROTATIONS).rev() {
            let dst = self.dir.join(format!("{}.{}", BUG_LOG_FILENAME, idx));
            if idx == MAX_LOG_ROTATIONS && dst.exists() {
                let _ = fs::remove_file(&dst);
            }
            let src = if idx == 1 {
                log_path.clone()
            } else {
                self.dir.join(format!("{}.{}", BUG_LOG_FILENAME, idx - 1))
            };
            if src.exists() {
                let _ = fs::rename(&src, &dst);
            }
        }
    }

    fn append_log_text(&mut self, text: &str) {
        if let Err(err) = fs::create_dir_all(&self.dir) {
            self.last_write_error = Some(format!("创建诊断目录失败: {}", sanitize_diagnostic_text(&err.to_string())));
            return;
        }
        self.rotate_log_if_needed();
        match OpenOptions::new().create(true).append(true).open(self.log_path()) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(text.as_bytes()).and_then(|_| file.flush()) {
                    self.last_write_error = Some(format!(
                        "追加写入故障日志失败: {}",
                        sanitize_diagnostic_text(&err.to_string())
                    ));
                } else {
                    self.last_write_error = None;
                }
            }
            Err(err) => {
                self.last_write_error = Some(format!(
                    "打开故障日志失败: {}",
                    sanitize_diagnostic_text(&err.to_string())
                ));
            }
        }
    }

    fn push_incident(&mut self, mut incident: BugIncident) -> BugIncident {
        // 连续相同错误合并次数与首末时间
        if let Some(latest) = self.state.incidents.first_mut() {
            if latest.kind == incident.kind
                && latest.task_name == incident.task_name
                && latest.error_code == incident.error_code
                && latest.last_success_node == incident.last_success_node
                && latest.waiting_node == incident.waiting_node
                && latest.recovered_at.is_none()
            {
                latest.occurrence_count = latest.occurrence_count.saturating_add(1);
                latest.last_seen_at = incident.last_seen_at.clone();
                latest.completed_battles = incident.completed_battles;
                latest.elapsed_secs = incident.elapsed_secs;
                latest.retries = incident.retries;
                latest.unread = true;
                if !incident.trail.is_empty() {
                    latest.trail = incident.trail;
                }
                let merged = latest.clone();
                self.append_log_text(&format_incident_log_entry(&merged, false, false));
                self.persist_state();
                return merged;
            }
        }

        incident.unread = true;
        self.state.incidents.insert(0, incident.clone());
        if self.state.incidents.len() > MAX_INCIDENTS {
            self.state.incidents.truncate(MAX_INCIDENTS);
        }
        self.append_log_text(&format_incident_log_entry(&incident, false, false));
        self.persist_state();
        incident
    }

    fn reconcile_interrupted_run(&mut self) -> Option<BugIncident> {
        let active = self.state.active_run.clone()?;
        // 同一 run_id 仅补记一次
        if self.state.reconciled_run_ids.contains(&active.run_id) {
            self.state.active_run = None;
            self.persist_state();
            return None;
        }
        // 若旧进程仍在运行，不误判为异常中断
        if active.pid != std::process::id() && is_process_alive(active.pid) {
            return None;
        }

        // 若是主动停止或羁绊目标停止，不补记故障
        if active.manual_stop_requested || active.bond_goal_stopped {
            self.state.reconciled_run_ids.push(active.run_id.clone());
            self.state.active_run = None;
            self.persist_state();
            return None;
        }

        let last_ok = active
            .last_success_node
            .clone()
            .unwrap_or_else(|| "尚未确认首个成功节点".to_string());
        let waiting = active
            .waiting_node
            .clone()
            .unwrap_or_else(|| "未知（进程异常退出前未上报当前等待节点）".to_string());
        let prog = format_progress(active.completed_battles, active.target_battles);
        let summary = format!(
            "{} {} · 上次任务异常中断，原因未确认（最后成功：{}）",
            task_mode_label(&active.task_mode),
            prog,
            last_ok
        );
        let now = now_iso_tz();
        let elapsed_secs = DateTime::parse_from_rfc3339(&active.started_at)
            .ok()
            .and_then(|s| DateTime::parse_from_rfc3339(&active.last_heartbeat_at).ok().map(|e| (e - s).num_seconds().max(0) as u64))
            .unwrap_or(0);

        let inc = BugIncident {
            event_id: next_event_id(),
            kind: "interrupted".to_string(),
            unread: true,
            summary,
            first_seen_at: now.clone(),
            last_seen_at: now,
            occurrence_count: 1,
            app_version: active.app_version.clone(),
            run_id: active.run_id.clone(),
            task_name: active.task_name.clone(),
            task_mode: active.task_mode.clone(),
            completed_battles: active.completed_battles,
            target_battles: active.target_battles,
            sanitized_settings: active.sanitized_settings.clone(),
            last_success_node: last_ok.clone(),
            waiting_node: waiting.clone(),
            current_status: "上次任务异常中断，原因未确认".to_string(),
            elapsed_secs,
            retries: active.retries,
            capture_status: active.capture_status.clone(),
            error_code: "ABNORMAL_EXIT_NO_END_MARKER".to_string(),
            error_summary: "检测到上次运行缺少正常结束/手动停止标记且旧进程已退出，已保留最后可落盘轨迹。".to_string(),
            original_failed_node: active.original_failed_node.clone(),
            original_failure_stage: active.original_failure_stage.clone(),
            original_failure_reason: active.original_failure_reason.clone(),
            confirmed_stage: active.confirmed_stage.clone(),
            stage_timings: active.stage_timings.clone(),
            known_facts: vec![
                format!("任务启动于 {}，最后心跳 {}。", active.started_at, active.last_heartbeat_at),
                format!("最后已确认成功步骤：{}。", last_ok),
                format!("已确认完成场数：{}。", prog),
                "下次启动时确认旧进程已不在运行，未自动续刷或重放出售/梦火操作。".to_string(),
            ],
            hypothesis: "原因未确认（可能为程序被强杀、崩溃、系统重启或断电；最后数条内存轨迹可能未能落盘）。".to_string(),
            suggestion: "请先核对游戏当前画面与体力/从者仓库状态，确认无误后再手动启动；如需排查请点击「导出本次故障」。".to_string(),
            recovered_at: None,
            trail: active.trail.clone(),
        };

        self.state.reconciled_run_ids.push(active.run_id.clone());
        if self.state.reconciled_run_ids.len() > MAX_RECONCILED_RUNS {
            let drain = self.state.reconciled_run_ids.len() - MAX_RECONCILED_RUNS;
            self.state.reconciled_run_ids.drain(0..drain);
        }
        self.state.active_run = None;
        Some(self.push_incident(inc))
    }

    fn start_run(
        &mut self,
        instance_id: &str,
        root_task_id: Option<i64>,
        entry: &str,
        pipeline_override: &str,
    ) {
        let now = now_iso_tz();
        let now_mono = Instant::now();
        let task_mode = infer_task_mode(entry).to_string();
        let target_battles = extract_target_battles_from_override(pipeline_override);
        let sanitized_settings = extract_sanitized_settings_summary(entry, pipeline_override);
        let mut trail = Vec::new();
        trail.push(TrailStep {
            timestamp: now.clone(),
            stage: "任务启动".to_string(),
            node: sanitize_diagnostic_text(entry),
            status: "started".to_string(),
            detail: format!("目标场数：{}", format_progress(0, target_battles)),
        });
        let run = ActiveRunRecord {
            run_id: next_run_id(),
            instance_id: instance_id.to_string(),
            pid: std::process::id(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            root_task_id,
            task_name: sanitize_diagnostic_text(entry),
            task_mode,
            target_battles,
            completed_battles: 0,
            sanitized_settings,
            started_at: now.clone(),
            last_heartbeat_at: now.clone(),
            last_progress_at: now,
            last_success_node: None,
            waiting_node: Some(sanitize_diagnostic_text(entry)),
            waiting_for_support: false,
            retries: 0,
            capture_status: CAPTURE_UNKNOWN_INIT.to_string(),
            manual_stop_requested: false,
            bond_goal_stopped: false,
            active_stall_event_id: None,
            original_failed_node: None,
            original_failure_stage: None,
            original_failure_reason: None,
            confirmed_stage: None,
            stage_timings: Vec::new(),
            trail,
            same_node_streak: 0,
            last_node_seen: None,
            last_recognition_mono: None,
            started_mono: Some(now_mono),
            last_heartbeat_mono: Some(now_mono),
            last_progress_mono: Some(now_mono),
            last_distinct_progress_mono: Some(now_mono),
            last_flushed_mono: Some(now_mono),
            current_stage_started_mono: Some(now_mono),
            current_stage_name: Some("任务启动".to_string()),
            current_stage_node: Some(sanitize_diagnostic_text(entry)),
            dirty: false,
        };
        self.active_stage_label = None;
        self.state.active_run = Some(run);
        self.persist_state();
    }

    fn record_stage_timing(
        run: &mut ActiveRunRecord,
        stage: &str,
        node: &str,
        duration_ms: u64,
        retries: u32,
        detail: String,
    ) {
        run.stage_timings.push(StageTiming {
            stage: sanitize_diagnostic_text(stage),
            node: sanitize_diagnostic_text(node),
            duration_ms,
            retries,
            detail: sanitize_diagnostic_text(&detail),
        });
        if run.stage_timings.len() > MAX_STAGE_TIMINGS {
            let drain = run.stage_timings.len() - MAX_STAGE_TIMINGS;
            run.stage_timings.drain(0..drain);
        }
    }

    fn transition_stage(run: &mut ActiveRunRecord, stage: &str, node: &str, now_mono: Instant) {
        if run.current_stage_name.as_deref() == Some(stage) {
            return;
        }
        if let (Some(prev_stage), Some(started)) = (
            run.current_stage_name.take(),
            run.current_stage_started_mono.take(),
        ) {
            let prev_node = run
                .current_stage_node
                .take()
                .unwrap_or_else(|| prev_stage.clone());
            let dur = started.elapsed().as_millis() as u64;
            if dur >= 10 {
                Self::record_stage_timing(run, &prev_stage, &prev_node, dur, 0, String::new());
            }
        }
        run.current_stage_name = Some(stage.to_string());
        run.current_stage_node = Some(sanitize_diagnostic_text(node));
        run.current_stage_started_mono = Some(now_mono);
    }

    fn append_trail_step(run: &mut ActiveRunRecord, stage: &str, node: &str, status: &str, detail: String) {
        let step = TrailStep {
            timestamp: now_iso_tz(),
            stage: stage.to_string(),
            node: sanitize_diagnostic_text(node),
            status: status.to_string(),
            detail: sanitize_diagnostic_text(&detail),
        };
        // 避免同一节点同状态刷屏
        if let Some(last) = run.trail.last() {
            if last.node == step.node && last.status == step.status && last.detail == step.detail {
                return;
            }
        }
        run.trail.push(step);
        if run.trail.len() > MAX_TRAIL_STEPS {
            let drain = run.trail.len() - MAX_TRAIL_STEPS;
            run.trail.drain(0..drain);
        }
    }

    fn handle_maa_event(&mut self, instance_id: &str, msg: &str, detail_raw: &str) -> Option<BugIncident> {
        let parsed: Value = serde_json::from_str(detail_raw).unwrap_or(Value::Null);
        let task_id = parsed.get("task_id").and_then(|v| v.as_i64());
        let node_name = parsed
            .get("node_details")
            .and_then(|nd| nd.get("name"))
            .and_then(|v| v.as_str())
            .or_else(|| parsed.get("name").and_then(|v| v.as_str()))
            .or_else(|| parsed.get("entry").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();

        let Some(run) = self.state.active_run.as_mut() else {
            return None;
        };
        if !run.instance_id.is_empty() && run.instance_id != instance_id {
            return None;
        }

        let now = now_iso_tz();
        let now_mono = Instant::now();
        run.last_heartbeat_at = now.clone();
        run.last_heartbeat_mono = Some(now_mono);

        // 0. 真实取帧/识别证据更新（绝不用普通非识别回调伪造取帧正常）
        if is_recognition_frame_event(msg) {
            run.last_recognition_mono = Some(now_mono);
            run.capture_status = CAPTURE_OBSERVED.to_string();
        }

        // 0.5 结构化阶段诊断回调（来自 finale_inventory / bond_rotation_action / auto_battle_repeat）
        if let Some(st) = parsed.get("focus").and_then(|f| f.get("asterloop_stage")) {
            let stage = st.get("stage").and_then(|v| v.as_str()).unwrap_or("执行阶段");
            let st_node = st
                .get("node")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(if node_name.is_empty() { stage } else { &node_name });
            let status = st.get("status").and_then(|v| v.as_str()).unwrap_or("info");
            let detail_text = st.get("detail").and_then(|v| v.as_str()).unwrap_or("");
            let duration_ms = st.get("duration_ms").and_then(|v| v.as_u64());
            let retries = st.get("retries").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if st.get("frame_observed").and_then(|v| v.as_bool()) == Some(true) {
                run.last_recognition_mono = Some(now_mono);
                run.capture_status = CAPTURE_OBSERVED.to_string();
            }
            if st.get("bond_goal_stop").and_then(|v| v.as_bool()) == Some(true) {
                run.bond_goal_stopped = true;
            }
            if let Some(err_code) = st.get("error_code").and_then(|v| v.as_str()) {
                if !err_code.is_empty() {
                    run.confirmed_stage = Some(sanitize_diagnostic_text(stage));
                    run.original_failed_node = Some(sanitize_diagnostic_text(st_node));
                    run.original_failure_stage = Some(sanitize_diagnostic_text(stage));
                    run.original_failure_reason = Some(sanitize_diagnostic_text(
                        if detail_text.is_empty() { err_code } else { detail_text },
                    ));
                    // 暂存在 active_run 的 confirmed_stage 与 error_code 语义通过 detail 透传
                    Self::append_trail_step(
                        run,
                        stage,
                        st_node,
                        "failed",
                        format!("[{}] {}", err_code, detail_text),
                    );
                }
            } else {
                Self::append_trail_step(run, stage, st_node, status, detail_text.to_string());
                if status == "failed" {
                    run.original_failed_node = Some(sanitize_diagnostic_text(st_node));
                    run.original_failure_stage = Some(sanitize_diagnostic_text(stage));
                    run.confirmed_stage = Some(sanitize_diagnostic_text(stage));
                    if !detail_text.is_empty() {
                        run.original_failure_reason = Some(sanitize_diagnostic_text(detail_text));
                    }
                } else if status == "succeeded" || status == "started" || status == "info" {
                    run.last_progress_at = now.clone();
                    run.last_progress_mono = Some(now_mono);
                    run.last_distinct_progress_mono = Some(now_mono);
                    run.same_node_streak = 0;
                    if status == "succeeded" {
                        run.last_success_node = Some(sanitize_diagnostic_text(st_node));
                    }
                }
            }
            if let Some(dur) = duration_ms {
                Self::record_stage_timing(run, stage, st_node, dur, retries, detail_text.to_string());
            } else {
                Self::transition_stage(run, stage, st_node, now_mono);
            }
            let active_label = st
                .get("active_label")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string());
            run.dirty = true;
            if let Some(label) = active_label {
                self.active_stage_label = if label.is_empty() { None } else { Some(label) };
            }
            if status == "succeeded" {
                self.mark_stall_recovered_if_any();
            }
            return None;
        }

        // 1. 权威场次进度回传
        if let Some(prog) = parsed
            .get("focus")
            .or_else(|| parsed.pointer("/node_details/focus"))
            .and_then(|f| f.get("asterloop_farming_progress"))
        {
            let prog_root = prog.get("root_task_id").and_then(|v| v.as_i64());
            let matches_root = match (run.root_task_id, prog_root) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            };
            if matches_root {
                if let Some(done) = prog.get("completed").and_then(|v| v.as_u64()) {
                    let done_u32 = done as u32;
                    if done_u32 > run.completed_battles {
                        run.completed_battles = done_u32;
                        run.last_progress_at = now.clone();
                        run.last_progress_mono = Some(now_mono);
                        run.last_distinct_progress_mono = Some(now_mono);
                        run.same_node_streak = 0;
                        run.last_success_node = Some(format!(
                            "胜场回传 ({})",
                            format_progress(run.completed_battles, run.target_battles)
                        ));
                        let reason = prog.get("reason").and_then(|v| v.as_str()).unwrap_or("victory");
                        if reason == "bond_stop" {
                            run.bond_goal_stopped = true;
                        }
                        Self::append_trail_step(
                            run,
                            "胜场回传",
                            "星回-周回场次进度",
                            "succeeded",
                            format!(
                                "累计 {}（reason={}）",
                                format_progress(run.completed_battles, run.target_battles),
                                reason
                            ),
                        );
                        self.active_stage_label = None;
                        self.mark_stall_recovered_if_any();
                        // 胜场变化属于关键持久化边界，立即原子落盘
                        self.persist_state();
                        return None;
                    }
                }
            }
        }

        // 2. 节点里程碑追踪（非关键节点合并写入，避免回调锁内频繁同步写盘引入额外延迟）
        let mut progressed_since_stall = false;
        let mut next_active_label: Option<Option<&'static str>> = None;
        if msg == "Node.PipelineNode.Starting" && !node_name.is_empty() {
            if run.last_node_seen.as_deref() == Some(node_name.as_str()) {
                run.same_node_streak = run.same_node_streak.saturating_add(1);
            } else {
                run.last_node_seen = Some(node_name.clone());
                run.same_node_streak = 1;
            }
            // 进入后续羁绊换人或新战斗时清除旧的 bond_goal_stopped，避免吞掉后续换人失败
            if node_name.starts_with("羁绊换人-") || node_name == "原生自动战斗入口" {
                run.bond_goal_stopped = false;
            }
            run.waiting_node = Some(sanitize_diagnostic_text(&node_name));
            run.waiting_for_support = is_support_wait_node(&node_name);
            if node_name.contains("重试") || node_name.contains("助战刷新") {
                run.retries = run.retries.saturating_add(1);
            }
            let stage_opt = classify_node_stage(&node_name);
            if let Some(stage) = stage_opt {
                Self::transition_stage(run, stage, &node_name, now_mono);
                Self::append_trail_step(run, stage, &node_name, "starting", String::new());
                run.dirty = true;
            }
            if let Some(lbl) = friendly_running_stage_label(&node_name, stage_opt) {
                next_active_label = Some(Some(lbl));
            } else if node_name == "原生自动战斗入口" || node_name == "执行原生自动战斗" {
                next_active_label = Some(None);
            }
        } else if msg == "Node.PipelineNode.Succeeded" && !node_name.is_empty() {
            let prev_ok = run.last_success_node.as_deref();
            let distinct = prev_ok != Some(node_name.as_str());
            run.last_success_node = Some(sanitize_diagnostic_text(&node_name));
            run.last_progress_at = now.clone();
            run.last_progress_mono = Some(now_mono);
            if distinct || run.same_node_streak < SAME_NODE_SPIN_THRESHOLD {
                run.last_distinct_progress_mono = Some(now_mono);
                if distinct {
                    run.same_node_streak = 0;
                }
            }
            if is_confirmed_bond_goal_stop(&node_name, &parsed) {
                run.bond_goal_stopped = true;
                run.dirty = true;
            }
            if !is_support_wait_node(&node_name) {
                run.waiting_for_support = false;
            }
            if let Some(stage) = classify_node_stage(&node_name) {
                Self::transition_stage(run, stage, &node_name, now_mono);
                Self::append_trail_step(run, stage, &node_name, "succeeded", String::new());
                run.dirty = true;
            }
            if distinct {
                progressed_since_stall = true;
            }
        } else if (msg == "Node.PipelineNode.Failed"
            || msg == "Node.Action.Failed"
            || msg == "Node.NextList.Failed")
            && !node_name.is_empty()
        {
            if !is_wrapper_failure_node(&node_name) {
                let stage = classify_node_stage(&node_name).unwrap_or("执行失败");
                let reason = if msg == "Node.NextList.Failed" {
                    format!("{} 识别超时（next 列表未命中任何节点）", node_name)
                } else {
                    format!("{} 执行失败（{}）", node_name, msg)
                };
                if run.original_failed_node.is_none() {
                    run.original_failed_node = Some(sanitize_diagnostic_text(&node_name));
                    run.original_failure_stage = Some(stage.to_string());
                    run.original_failure_reason = Some(sanitize_diagnostic_text(&reason));
                    run.confirmed_stage = Some(stage.to_string());
                }
                Self::append_trail_step(run, stage, &node_name, "failed", reason);
                run.dirty = true;
            }
        }

        // 3. 顶层任务终态处理（忽略 Context::run_task 产生的子 task_id 终态！）
        let is_terminal = msg == "Tasker.Task.Succeeded" || msg == "Tasker.Task.Failed";
        let is_root = if is_terminal {
            match (run.root_task_id, task_id) {
                (Some(root_id), Some(ev_id)) => root_id == ev_id,
                (None, _) => true,
                _ => false,
            }
        } else {
            false
        };
        let should_flush = !is_root
            && run.dirty
            && run
                .last_flushed_mono
                .map(|t| t.elapsed() >= Duration::from_millis(MIN_FLUSH_INTERVAL_MS))
                .unwrap_or(true);
        if should_flush {
            run.last_flushed_mono = Some(now_mono);
            run.dirty = false;
        }
        // 释放 `run` 借用后再调用 self 方法
        if let Some(lbl_opt) = next_active_label {
            self.active_stage_label = lbl_opt.map(|s| s.to_string());
        }
        if progressed_since_stall {
            self.mark_stall_recovered_if_any();
        }
        if is_root {
            self.active_stage_label = None;
            let mut ended = self.state.active_run.take().unwrap();
            // 收尾最后一段阶段耗时
            if let (Some(prev_stage), Some(started)) = (
                ended.current_stage_name.take(),
                ended.current_stage_started_mono.take(),
            ) {
                let prev_node = ended
                    .current_stage_node
                    .take()
                    .unwrap_or_else(|| prev_stage.clone());
                let dur = started.elapsed().as_millis() as u64;
                if dur >= 10 {
                    Self::record_stage_timing(&mut ended, &prev_stage, &prev_node, dur, 0, String::new());
                }
            }
            if msg == "Tasker.Task.Succeeded" || ended.manual_stop_requested || ended.bond_goal_stopped {
                // 正常完成 / 主动停止 / 按羁绊规则停止 -> 绝不报错，写入结束并清理 activeRun
                self.state.reconciled_run_ids.push(ended.run_id.clone());
                self.persist_state();
                return None;
            }
            // 任务异常失败 -> 保留原始失败节点、阶段与脱敏原因，绝不被外层「终章」覆盖
            let last_ok = ended
                .last_success_node
                .clone()
                .unwrap_or_else(|| "尚未确认首个成功步骤".to_string());
            let waiting = ended
                .original_failed_node
                .clone()
                .or_else(|| ended.waiting_node.clone())
                .unwrap_or_else(|| "未知".to_string());
            let prog = format_progress(ended.completed_battles, ended.target_battles);
            let elapsed = ended
                .started_mono
                .map(|m| m.elapsed().as_secs())
                .unwrap_or(0);
            let error_code = Self::infer_failure_error_code(&ended, &waiting);
            let error_summary = ended
                .original_failure_reason
                .clone()
                .unwrap_or_else(|| format!("顶层任务 {} 返回失败状态（节点：{}）。", ended.task_name, waiting));
            let current_status = format!(
                "任务失败中止（最后成功：{}，失败节点：{}）",
                last_ok, waiting
            );
            let summary = format!(
                "{} {} · 最后成功「{}」，在「{}」中断",
                task_mode_label(&ended.task_mode),
                prog,
                last_ok,
                waiting
            );
            let mut known_facts = vec![
                format!("已完成场数：{}。", prog),
                format!("最后确认成功的节点：{}。", last_ok),
                format!("原始失败/中断节点：{}。", waiting),
            ];
            if let Some(ref st) = ended.original_failure_stage {
                known_facts.push(format!("已确认失败阶段：{}。", st));
            }
            let inc = BugIncident {
                event_id: next_event_id(),
                kind: "error".to_string(),
                unread: true,
                summary,
                first_seen_at: now.clone(),
                last_seen_at: now,
                occurrence_count: 1,
                app_version: ended.app_version.clone(),
                run_id: ended.run_id.clone(),
                task_name: ended.task_name.clone(),
                task_mode: ended.task_mode.clone(),
                completed_battles: ended.completed_battles,
                target_battles: ended.target_battles,
                sanitized_settings: ended.sanitized_settings.clone(),
                last_success_node: last_ok.clone(),
                waiting_node: waiting.clone(),
                current_status,
                elapsed_secs: elapsed,
                retries: ended.retries,
                capture_status: ended.capture_status.clone(),
                error_code,
                error_summary,
                original_failed_node: ended.original_failed_node.clone(),
                original_failure_stage: ended.original_failure_stage.clone(),
                original_failure_reason: ended.original_failure_reason.clone(),
                confirmed_stage: ended.confirmed_stage.clone(),
                stage_timings: ended.stage_timings,
                known_facts,
                hypothesis: "可能为游戏画面未按预期切换、弹窗遮挡、资源识别未命中或脚本条件未满足（具体原因以游戏当前画面与轨迹为准）。".to_string(),
                suggestion: "请查看游戏当前画面并核对对应步骤；如需协助排查，请点击「导出本次故障」发送单个脱敏文件。".to_string(),
                recovered_at: None,
                trail: ended.trail,
            };
            self.state.reconciled_run_ids.push(ended.run_id);
            return Some(self.push_incident(inc));
        }

        if should_flush {
            self.persist_state();
        }
        None
    }

    fn infer_failure_error_code(ended: &ActiveRunRecord, failed_node: &str) -> String {
        for step in ended.trail.iter().rev() {
            if step.status == "failed" {
                for code in [
                    "FINALE_RETURN_HOME_FAILED",
                    "FINALE_SELL_FAILED",
                    "FINALE_RETURN_QUEST_FAILED",
                    "FINALE_STILL_FULL_AFTER_CLEAN",
                    "BOND_ROTATION_FAILED",
                ] {
                    if step.detail.contains(code) {
                        return code.to_string();
                    }
                }
            }
        }
        let sell_started = ended
            .trail
            .iter()
            .any(|s| s.stage == "变还开始" || s.stage == "变还完成");
        let sell_done = ended
            .trail
            .iter()
            .any(|s| s.stage == "变还完成" && s.status == "succeeded");
        if ended.task_mode == "finale" {
            if !sell_started
                && (failed_node == "回主界面"
                    || failed_node == "主界面判断-main-ui"
                    || failed_node == "无弹窗"
                    || ended.original_failure_stage.as_deref() == Some("返回主界面")
                    || ended.original_failure_stage.as_deref() == Some("确认无弹窗"))
            {
                return "FINALE_RETURN_HOME_FAILED".to_string();
            }
            if sell_started && !sell_done {
                return "FINALE_SELL_FAILED".to_string();
            }
            if sell_done
                && (ended.original_failure_stage.as_deref() == Some("回关")
                    || ended.original_failure_stage.as_deref() == Some("助战"))
            {
                return "FINALE_RETURN_QUEST_FAILED".to_string();
            }
        }
        if failed_node.contains("羁绊换人")
            || ended.original_failure_stage.as_deref() == Some("羁绊换人")
            || ended.original_failure_stage.as_deref() == Some("候补检索")
            || ended.original_failure_stage.as_deref() == Some("读取羁绊与上限")
        {
            return "BOND_ROTATION_FAILED".to_string();
        }
        "TASK_EXECUTION_FAILED".to_string()
    }

    fn mark_stall_recovered_if_any(&mut self) {
        let stall_id = self
            .state
            .active_run
            .as_mut()
            .and_then(|r| r.active_stall_event_id.take());
        let Some(event_id) = stall_id else {
            return;
        };
        let now = now_iso_tz();
        if let Some(inc) = self.state.incidents.iter_mut().find(|i| i.event_id == event_id) {
            inc.recovered_at = Some(now.clone());
            let line = format!(
                "[{}] [{}] 关联恢复：任务已继续推进（当前状态已恢复正常）。\n----------------------------------------------------------------\n",
                event_id, now
            );
            self.append_log_text(&line);
        }
    }

    fn check_suspected_stall(&mut self) -> Option<BugIncident> {
        let run = self.state.active_run.as_ref()?;
        if run.manual_stop_requested || run.bond_goal_stopped || run.active_stall_event_id.is_some() {
            return None;
        }
        let no_progress_secs = run
            .last_distinct_progress_mono
            .or(run.last_progress_mono)
            .map(|m| m.elapsed().as_secs())
            .unwrap_or(0);
        let no_heartbeat_secs = run
            .last_heartbeat_mono
            .map(|m| m.elapsed().as_secs())
            .unwrap_or(0);
        let no_reco_secs = run
            .last_recognition_mono
            .map(|m| m.elapsed().as_secs())
            .unwrap_or(no_progress_secs);
        let capture_stalled = no_reco_secs >= STALL_NO_HEARTBEAT_SECS
            && no_heartbeat_secs >= STALL_NO_HEARTBEAT_SECS;

        // 正常查找指定助战时（如 Chaldea助战action / 助战刷新）只要取帧/识别仍活跃，绝不误报停滞；
        // 但若长时间完全失去取帧/识别回调，仍须提示取帧可能中断。
        if run.waiting_for_support {
            if !capture_stalled {
                return None;
            }
        }

        let spin_looping = run.same_node_streak >= SAME_NODE_SPIN_THRESHOLD
            && no_progress_secs >= STALL_NON_SUPPORT_SECS;
        let triggered = capture_stalled
            || spin_looping
            || no_progress_secs >= STALL_NON_SUPPORT_SECS;
        if !triggered {
            return None;
        }

        let last_ok = run
            .last_success_node
            .clone()
            .unwrap_or_else(|| "尚未确认首个成功步骤".to_string());
        let waiting = run
            .waiting_node
            .clone()
            .unwrap_or_else(|| "未知".to_string());
        let prog = format_progress(run.completed_battles, run.target_battles);
        let now = now_iso_tz();
        let elapsed = run.started_mono.map(|m| m.elapsed().as_secs()).unwrap_or(no_progress_secs);
        let event_id = next_event_id();

        let (stall_detail, capture_desc) = if capture_stalled {
            (
                format!(
                    "已 {} 秒未收到新回调与取帧/识别证据（仍在等待，未自动重启）",
                    no_heartbeat_secs
                ),
                CAPTURE_STALLED.to_string(),
            )
        } else if spin_looping {
            (
                format!(
                    "有回调持续到达，但在「{}」原地重复 {} 次且 {} 秒无阶段推进（仍在等待，未自动重启）",
                    waiting, run.same_node_streak, no_progress_secs
                ),
                run.capture_status.clone(),
            )
        } else if waiting == "羁绊换人-等待助战" {
            (
                format!(
                    "正在等待助战列表加载（{}），已 {} 秒尚未进入助战查找（仍在等待，未自动重启）",
                    waiting, no_progress_secs
                ),
                run.capture_status.clone(),
            )
        } else {
            (
                format!(
                    "连续 {} 秒无有效进展（最后心跳距今 {} 秒），仍在等待，未自动重启",
                    no_progress_secs, no_heartbeat_secs
                ),
                run.capture_status.clone(),
            )
        };

        let inc = BugIncident {
            event_id: event_id.clone(),
            kind: "suspected_stall".to_string(),
            unread: true,
            summary: format!(
                "{} {} · 最后成功「{}」，已在「{}」等待 {} 秒（仍在等待）",
                task_mode_label(&run.task_mode),
                prog,
                last_ok,
                waiting,
                no_progress_secs
            ),
            first_seen_at: now.clone(),
            last_seen_at: now,
            occurrence_count: 1,
            app_version: run.app_version.clone(),
            run_id: run.run_id.clone(),
            task_name: run.task_name.clone(),
            task_mode: run.task_mode.clone(),
            completed_battles: run.completed_battles,
            target_battles: run.target_battles,
            sanitized_settings: run.sanitized_settings.clone(),
            last_success_node: last_ok.clone(),
            waiting_node: waiting.clone(),
            current_status: stall_detail.clone(),
            elapsed_secs: elapsed,
            retries: run.retries,
            capture_status: capture_desc,
            error_code: if capture_stalled {
                "SUSPECTED_CAPTURE_STALL".to_string()
            } else if spin_looping {
                "SUSPECTED_SPIN_LOOP".to_string()
            } else {
                "SUSPECTED_STALL".to_string()
            },
            error_summary: stall_detail,
            original_failed_node: Some(waiting.clone()),
            original_failure_stage: classify_node_stage(&waiting).map(|s| s.to_string()),
            original_failure_reason: None,
            confirmed_stage: classify_node_stage(&waiting).map(|s| s.to_string()),
            stage_timings: run.stage_timings.clone(),
            known_facts: vec![
                format!("已完成场数：{}。", prog),
                format!("最后确认成功节点：{}。", last_ok),
                format!(
                    "当前等待节点：{}，已 {} 秒无有效阶段推进（同节点连续 {} 次）。",
                    waiting, no_progress_secs, run.same_node_streak
                ),
            ],
            hypothesis: "原因未知（可能为列表尚未加载、弹窗遮挡、画面停留在意外界面或取帧中断；任务仍在等待，不会自行重开）。".to_string(),
            suggestion: "请查看游戏画面是否正常；若已卡住请先手动停止并点击「导出本次故障」，若仍在加载可稍候观察。".to_string(),
            recovered_at: None,
            trail: run.trail.clone(),
        };

        if let Some(active) = self.state.active_run.as_mut() {
            active.active_stall_event_id = Some(event_id);
        }
        Some(self.push_incident(inc))
    }

    fn mark_manual_stop(&mut self, instance_id: &str) {
        if let Some(run) = self.state.active_run.as_mut() {
            if run.instance_id.is_empty() || run.instance_id == instance_id {
                run.manual_stop_requested = true;
                self.persist_state();
            }
        }
    }

    fn mark_read(&mut self, event_id: &str) -> bool {
        let mut changed = false;
        for inc in &mut self.state.incidents {
            if inc.event_id == event_id && inc.unread {
                inc.unread = false;
                changed = true;
            }
        }
        if changed {
            self.persist_state();
        }
        changed
    }

    fn mark_all_read(&mut self) -> usize {
        let mut count = 0;
        for inc in &mut self.state.incidents {
            if inc.unread {
                inc.unread = false;
                count += 1;
            }
        }
        if count > 0 {
            self.persist_state();
        }
        count
    }

    fn export_incident(&mut self, event_id: &str, is_test_data: bool) -> Result<ExportIncidentResult, String> {
        let inc = self
            .state
            .incidents
            .iter()
            .find(|i| i.event_id == event_id)
            .cloned()
            .ok_or_else(|| format!("未找到故障记录：{}", event_id))?;
        let exports_dir = self.dir.join("exports");
        fs::create_dir_all(&exports_dir).map_err(|e| format!("创建导出目录失败: {}", e))?;
        let safe_id: String = event_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        let file_name = format!("Asterloop-bug-{}.txt", safe_id);
        let file_path = exports_dir.join(&file_name);
        let content = format_incident_log_entry(&inc, true, is_test_data);
        fs::write(&file_path, content.as_bytes()).map_err(|e| format!("写入导出文件失败: {}", e))?;
        Ok(ExportIncidentResult {
            event_id: inc.event_id,
            file_name,
            file_path: file_path.to_string_lossy().to_string(),
            content,
        })
    }

    fn snapshot(&self) -> BugReportSnapshot {
        let unread_count = self.state.incidents.iter().filter(|i| i.unread).count();
        BugReportSnapshot {
            unread_count,
            incidents: self.state.incidents.clone(),
            active_run: self.state.active_run.clone(),
            active_stage_label: self.active_stage_label.clone(),
            diagnostics_dir: self.dir.to_string_lossy().to_string(),
            log_file_path: self.log_path().to_string_lossy().to_string(),
            last_write_error: self.last_write_error.clone(),
        }
    }
}

fn manager() -> &'static Mutex<BugReportManager> {
    MANAGER.get_or_init(|| Mutex::new(BugReportManager::new_in_dir(resolve_diagnostics_dir())))
}

fn emit_updated(app: Option<&tauri::AppHandle>, snap: &BugReportSnapshot) {
    if let Some(app_handle) = app {
        let _ = app_handle.emit("bug-report-updated", snap);
        crate::taskbar_alert::sync_from_bug_snapshot(app_handle, snap, false);
    }
}

/// 应用启动时调用一次：补记上次异常中断的任务（绝不重复记账），并启动低开销疑似卡住监测线程
pub fn init_on_startup(app: &tauri::AppHandle) {
    let snap = {
        let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        let _ = mgr.reconcile_interrupted_run();
        mgr.snapshot()
    };
    emit_updated(Some(app), &snap);

    let app_for_watchdog = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(10));
        let triggered_snap = {
            let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(run) = mgr.state.active_run.as_mut() {
                if run.dirty {
                    run.dirty = false;
                    run.last_flushed_mono = Some(Instant::now());
                    mgr.persist_state();
                }
            }
            if mgr.check_suspected_stall().is_some() {
                Some(mgr.snapshot())
            } else {
                None
            }
        };
        if let Some(s) = triggered_snap {
            emit_updated(Some(&app_for_watchdog), &s);
        }
    });
}

pub fn on_task_posted(
    app: &tauri::AppHandle,
    instance_id: &str,
    task_id: i64,
    entry: &str,
    pipeline_override: &str,
) {
    let snap = {
        let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        mgr.start_run(instance_id, Some(task_id), entry, pipeline_override);
        mgr.snapshot()
    };
    emit_updated(Some(app), &snap);
}

pub fn on_manual_stop_requested(instance_id: &str) {
    let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
    mgr.mark_manual_stop(instance_id);
}

pub fn on_maa_event(app: &tauri::AppHandle, instance_id: &str, msg: &str, detail: &str) {
    let maybe_snap = {
        let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        let prev_label = mgr.active_stage_label.clone();
        let prev_battles = mgr.state.active_run.as_ref().map(|r| r.completed_battles);
        let prev_stall_rec = mgr
            .state
            .incidents
            .first()
            .and_then(|i| i.recovered_at.clone());
        let created = mgr.handle_maa_event(instance_id, msg, detail);
        let label_changed = mgr.active_stage_label != prev_label;
        let battles_changed = mgr.state.active_run.as_ref().map(|r| r.completed_battles) != prev_battles;
        let stall_recovered = mgr
            .state
            .incidents
            .first()
            .and_then(|i| i.recovered_at.clone())
            != prev_stall_rec;
        if created.is_some()
            || label_changed
            || battles_changed
            || stall_recovered
            || msg == "Tasker.Task.Succeeded"
            || msg == "Tasker.Task.Failed"
        {
            Some(mgr.snapshot())
        } else {
            None
        }
    };
    if let Some(snap) = maybe_snap {
        emit_updated(Some(app), &snap);
    }
}

pub fn get_state_impl() -> BugReportSnapshot {
    let mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
    mgr.snapshot()
}

pub fn mark_read_impl(app: Option<&tauri::AppHandle>, event_id: &str) -> BugReportSnapshot {
    let snap = {
        let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        mgr.mark_read(event_id);
        mgr.snapshot()
    };
    emit_updated(app, &snap);
    snap
}

pub fn mark_all_read_impl(app: Option<&tauri::AppHandle>) -> BugReportSnapshot {
    let snap = {
        let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        mgr.mark_all_read();
        mgr.snapshot()
    };
    emit_updated(app, &snap);
    snap
}

pub fn export_incident_impl(event_id: &str, is_test_data: bool) -> Result<ExportIncidentResult, String> {
    let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
    mgr.export_incident(event_id, is_test_data)
}

pub fn open_diagnostics_dir_impl() -> Result<String, String> {
    let dir = {
        let mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        mgr.dir.clone()
    };
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建故障日志目录: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        let clean = dir.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        std::process::Command::new("explorer")
            .arg(&clean)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器: {}", e))?;
        return Ok(clean);
    }
    #[cfg(target_os = "macos")]
    {
        let path_str = dir.to_string_lossy().to_string();
        std::process::Command::new("open")
            .arg(&path_str)
            .spawn()
            .map_err(|e| format!("无法打开 Finder: {}", e))?;
        return Ok(path_str);
    }
    #[cfg(target_os = "linux")]
    {
        let path_str = dir.to_string_lossy().to_string();
        std::process::Command::new("xdg-open")
            .arg(&path_str)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器: {}", e))?;
        return Ok(path_str);
    }
}

pub fn handle_client_event_impl(
    app: Option<&tauri::AppHandle>,
    input: ClientBugEventInput,
) -> BugReportSnapshot {
    let snap = {
        let mut mgr = manager().lock().unwrap_or_else(|e| e.into_inner());
        match input.action.as_str() {
            "enrich_active_run" => {
                if let Some(run) = mgr.state.active_run.as_mut() {
                    if let Some(mode) = input.task_mode {
                        run.task_mode = mode;
                    }
                    if let Some(tb) = input.target_battles {
                        run.target_battles = Some(tb);
                    }
                    if let Some(s) = input.sanitized_settings {
                        run.sanitized_settings = sanitize_diagnostic_text(&s);
                    }
                    mgr.persist_state();
                }
            }
            "simulate_active_run" => {
                let now = now_iso_tz();
                let now_mono = Instant::now();
                let task_name = input.task_name.unwrap_or_else(|| "终章".to_string());
                let task_mode = input.task_mode.unwrap_or_else(|| infer_task_mode(&task_name).to_string());
                let completed = input.completed_battles.unwrap_or(0);
                let target = input.target_battles;
                let last_ok = input.last_success_node.clone();
                let waiting = input.waiting_node.clone();
                let mut trail = vec![TrailStep {
                    timestamp: now.clone(),
                    stage: "任务启动".to_string(),
                    node: sanitize_diagnostic_text(&task_name),
                    status: "started".to_string(),
                    detail: format!("目标场数：{}", format_progress(completed, target)),
                }];
                if let Some(ref ok_node) = last_ok {
                    trail.push(TrailStep {
                        timestamp: now.clone(),
                        stage: classify_node_stage(ok_node).unwrap_or("执行进度").to_string(),
                        node: sanitize_diagnostic_text(ok_node),
                        status: "succeeded".to_string(),
                        detail: format!("已确认完成 {}", format_progress(completed, target)),
                    });
                }
                if let Some(ref w_node) = waiting {
                    trail.push(TrailStep {
                        timestamp: now.clone(),
                        stage: classify_node_stage(w_node).unwrap_or("等待中").to_string(),
                        node: sanitize_diagnostic_text(w_node),
                        status: "starting".to_string(),
                        detail: "等待下一步确认".to_string(),
                    });
                }
                mgr.state.active_run = Some(ActiveRunRecord {
                    run_id: input.run_id.unwrap_or_else(next_run_id),
                    instance_id: input.instance_id.unwrap_or_else(|| "default".to_string()),
                    pid: std::process::id(),
                    app_version: env!("CARGO_PKG_VERSION").to_string(),
                    root_task_id: None,
                    task_name: sanitize_diagnostic_text(&task_name),
                    task_mode,
                    target_battles: target,
                    completed_battles: completed,
                    sanitized_settings: sanitize_diagnostic_text(
                        input.sanitized_settings.as_deref().unwrap_or("入口=终章"),
                    ),
                    started_at: now.clone(),
                    last_heartbeat_at: now.clone(),
                    last_progress_at: now,
                    last_success_node: last_ok.map(|s| sanitize_diagnostic_text(&s)),
                    waiting_node: waiting.map(|s| sanitize_diagnostic_text(&s)),
                    waiting_for_support: input.waiting_for_support.unwrap_or(false),
                    retries: 0,
                    capture_status: CAPTURE_UNKNOWN_INIT.to_string(),
                    manual_stop_requested: false,
                    bond_goal_stopped: false,
                    active_stall_event_id: None,
                    original_failed_node: None,
                    original_failure_stage: None,
                    original_failure_reason: None,
                    confirmed_stage: None,
                    stage_timings: Vec::new(),
                    trail,
                    same_node_streak: 0,
                    last_node_seen: None,
                    last_recognition_mono: None,
                    started_mono: Some(now_mono),
                    last_heartbeat_mono: Some(now_mono),
                    last_progress_mono: Some(now_mono),
                    last_distinct_progress_mono: Some(now_mono),
                    last_flushed_mono: Some(now_mono),
                    current_stage_started_mono: Some(now_mono),
                    current_stage_name: Some("任务启动".to_string()),
                    current_stage_node: Some(sanitize_diagnostic_text(&task_name)),
                    dirty: false,
                });
                mgr.persist_state();
            }
            "end_active_run" => {
                let outcome = input.outcome.as_deref().unwrap_or("completed");
                if let Some(mut run) = mgr.state.active_run.take() {
                    if outcome == "manual_stop" {
                        run.manual_stop_requested = true;
                    } else if outcome == "bond_stop" {
                        run.bond_goal_stopped = true;
                    }
                    mgr.state.reconciled_run_ids.push(run.run_id);
                    mgr.persist_state();
                }
            }
            "report_error" => {
                let now = now_iso_tz();
                let active = mgr.state.active_run.clone();
                let task_name = input
                    .task_name
                    .or_else(|| active.as_ref().map(|r| r.task_name.clone()))
                    .unwrap_or_else(|| "任务启动".to_string());
                let task_mode = input
                    .task_mode
                    .or_else(|| active.as_ref().map(|r| r.task_mode.clone()))
                    .unwrap_or_else(|| infer_task_mode(&task_name).to_string());
                let completed = input
                    .completed_battles
                    .or_else(|| active.as_ref().map(|r| r.completed_battles))
                    .unwrap_or(0);
                let target = input
                    .target_battles
                    .or_else(|| active.as_ref().and_then(|r| r.target_battles));
                let last_ok = input
                    .last_success_node
                    .or_else(|| active.as_ref().and_then(|r| r.last_success_node.clone()))
                    .unwrap_or_else(|| "无".to_string());
                let waiting = input
                    .waiting_node
                    .or_else(|| active.as_ref().and_then(|r| r.waiting_node.clone()))
                    .unwrap_or_else(|| "未知".to_string());
                let error_code = input
                    .error_code
                    .unwrap_or_else(|| "CLIENT_REPORTED_ERROR".to_string());
                let error_summary = sanitize_diagnostic_text(
                    input.error_summary.as_deref().unwrap_or("任务执行失败，原因未知"),
                );
                let prog = format_progress(completed, target);
                let mut trail = active.as_ref().map(|r| r.trail.clone()).unwrap_or_default();
                trail.push(TrailStep {
                    timestamp: now.clone(),
                    stage: classify_node_stage(&waiting).unwrap_or("异常中断").to_string(),
                    node: sanitize_diagnostic_text(&waiting),
                    status: "failed".to_string(),
                    detail: error_summary.clone(),
                });
                let inc = BugIncident {
                    event_id: next_event_id(),
                    kind: "error".to_string(),
                    unread: true,
                    summary: format!(
                        "{} {} · {}",
                        task_mode_label(&task_mode),
                        prog,
                        if last_ok != "无" {
                            format!("已到「{}」，尚未确认下一步（{}）", last_ok, error_summary)
                        } else {
                            error_summary.clone()
                        }
                    ),
                    first_seen_at: now.clone(),
                    last_seen_at: now,
                    occurrence_count: 1,
                    app_version: env!("CARGO_PKG_VERSION").to_string(),
                    run_id: active
                        .as_ref()
                        .map(|r| r.run_id.clone())
                        .unwrap_or_else(next_run_id),
                    task_name: sanitize_diagnostic_text(&task_name),
                    task_mode,
                    completed_battles: completed,
                    target_battles: target,
                    sanitized_settings: sanitize_diagnostic_text(
                        input
                            .sanitized_settings
                            .as_deref()
                            .or_else(|| active.as_ref().map(|r| r.sanitized_settings.as_str()))
                            .unwrap_or("无"),
                    ),
                    last_success_node: sanitize_diagnostic_text(&last_ok),
                    waiting_node: sanitize_diagnostic_text(&waiting),
                    current_status: format!("任务已中止：{}", error_summary),
                    elapsed_secs: active
                        .as_ref()
                        .and_then(|r| r.started_mono.map(|m| m.elapsed().as_secs()))
                        .unwrap_or(0),
                    retries: active.as_ref().map(|r| r.retries).unwrap_or(0),
                    capture_status: active
                        .as_ref()
                        .map(|r| r.capture_status.clone())
                        .unwrap_or_else(|| "未知".to_string()),
                    error_code: sanitize_diagnostic_text(&error_code),
                    error_summary: error_summary.clone(),
                    original_failed_node: Some(sanitize_diagnostic_text(&waiting)),
                    original_failure_stage: classify_node_stage(&waiting).map(|s| s.to_string()),
                    original_failure_reason: Some(error_summary.clone()),
                    confirmed_stage: classify_node_stage(&waiting).map(|s| s.to_string()),
                    stage_timings: active.as_ref().map(|r| r.stage_timings.clone()).unwrap_or_default(),
                    known_facts: vec![
                        format!("已完成场数：{}。", prog),
                        format!("最后成功步骤：{}。", sanitize_diagnostic_text(&last_ok)),
                        format!("中断时节点：{}。", sanitize_diagnostic_text(&waiting)),
                    ],
                    hypothesis: "异常由执行链路明确上报，具体现场请结合脱敏摘要与轨迹核对。".to_string(),
                    suggestion: sanitize_diagnostic_text(
                        input
                            .suggestion
                            .as_deref()
                            .unwrap_or("请检查游戏当前画面及设备连接后重试；如需排查可导出本次故障。"),
                    ),
                    recovered_at: None,
                    trail,
                };
                if let Some(ended) = mgr.state.active_run.take() {
                    mgr.state.reconciled_run_ids.push(ended.run_id);
                }
                mgr.push_incident(inc);
            }
            _ => {}
        }
        mgr.snapshot()
    };
    emit_updated(app, &snap);
    snap
}

#[tauri::command]
pub fn bug_report_get_state() -> BugReportSnapshot {
    get_state_impl()
}

#[tauri::command]
pub fn bug_report_mark_read(app: tauri::AppHandle, event_id: String) -> BugReportSnapshot {
    mark_read_impl(Some(&app), &event_id)
}

#[tauri::command]
pub fn bug_report_mark_all_read(app: tauri::AppHandle) -> BugReportSnapshot {
    mark_all_read_impl(Some(&app))
}

#[tauri::command]
pub fn bug_report_open_dir() -> Result<String, String> {
    open_diagnostics_dir_impl()
}

#[tauri::command]
pub fn bug_report_export_incident(
    event_id: String,
    is_test_data: Option<bool>,
) -> Result<ExportIncidentResult, String> {
    export_incident_impl(&event_id, is_test_data.unwrap_or(false))
}

#[tauri::command]
pub fn bug_report_client_event(
    app: tauri::AppHandle,
    input: ClientBugEventInput,
) -> BugReportSnapshot {
    handle_client_event_impl(Some(&app), input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use tempfile::tempdir;

    #[test]
    fn sanitize_strips_paths_ips_tokens_uids_and_images() {
        let raw = r"Failed at C:\Users\Alice\Desktop\MaaFgo and /Users/bob/work via 192.168.1.25:5555 emulator-5554 uid=100123456 token=ghp_1234567890abcdef123456 data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
        let clean = sanitize_diagnostic_text(raw);
        assert!(!clean.contains("Alice"));
        assert!(!clean.contains("bob"));
        assert!(!clean.contains("192.168.1.25"));
        assert!(!clean.contains("emulator-5554"));
        assert!(!clean.contains("100123456"));
        assert!(!clean.contains("ghp_1234567890abcdef123456"));
        assert!(!clean.contains("iVBORw0KGgo"));
        assert!(clean.contains("<USER_DIR>"));
        assert!(clean.contains("<IP_REDACTED>"));
        assert!(clean.contains("<DEVICE_REDACTED>"));
        assert!(clean.contains("<UID_REDACTED>"));
        assert!(clean.contains("<SECRET_REDACTED>"));
        assert!(clean.contains("<IMAGE_OMITTED>"));
    }

    #[test]
    fn crash_reconcile_recovers_once_and_never_double_counts() {
        let dir = tempdir().unwrap();
        let mut mgr = BugReportManager::new_in_dir(dir.path().to_path_buf());
        mgr.start_run(
            "inst-1",
            Some(500),
            "终章",
            r#"{"原生自动战斗_多次入口":{"attach":{"battle_count":37}},"终章-仓满整理":{"enabled":true,"attach":{"mode":"sell"}}}"#,
        );
        // 模拟运行到满仓返回助战确认后进程强杀（写入一个不存在的旧 PID）
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.Action.Succeeded",
            r#"{"task_id":501,"focus":{"asterloop_farming_progress":{"root_task_id":500,"battle":12,"completed":12,"target":37,"reason":"victory"}}}"#,
        );
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Succeeded",
            r#"{"task_id":502,"node_details":{"name":"终章-助战确认"}}"#,
        );
        mgr.state.active_run.as_mut().unwrap().pid = 999_991;
        mgr.persist_state();

        // 模拟重启 1：应补记 1 条未读中断故障
        let mut mgr2 = BugReportManager::new_in_dir(dir.path().to_path_buf());
        let recovered = mgr2.reconcile_interrupted_run();
        assert!(recovered.is_some());
        let inc = recovered.unwrap();
        assert_eq!(inc.error_code, "ABNORMAL_EXIT_NO_END_MARKER");
        assert_eq!(inc.completed_battles, 12);
        assert_eq!(inc.target_battles, Some(37));
        assert_eq!(inc.last_success_node, "终章-助战确认");
        assert!(inc.unread);
        assert!(dir.path().join(BUG_LOG_FILENAME).exists());

        // 模拟重启 2：重复启动绝不重复记账
        let mut mgr3 = BugReportManager::new_in_dir(dir.path().to_path_buf());
        assert!(mgr3.reconcile_interrupted_run().is_none());
        assert_eq!(mgr3.state.incidents.len(), 1);
        assert_eq!(mgr3.snapshot().unread_count, 1);

        // 查阅后消除红标但保留记录
        assert!(mgr3.mark_read(&inc.event_id));
        assert_eq!(mgr3.snapshot().unread_count, 0);
        assert_eq!(mgr3.state.incidents.len(), 1);

        // 单次导出脱敏文件
        let exported = mgr3.export_incident(&inc.event_id, true).unwrap();
        assert!(Path::new(&exported.file_path).exists());
        assert!(exported.content.contains("【测试数据样例】"));
        assert!(exported.content.contains("12/37"));
        assert!(exported.content.contains("终章-助战确认"));
    }

    #[test]
    fn manual_stop_bond_stop_and_support_wait_never_false_alert() {
        let dir = tempdir().unwrap();
        let mut mgr = BugReportManager::new_in_dir(dir.path().to_path_buf());

        // 1. 主动停止绝不报错
        mgr.start_run("inst-1", Some(600), "终章", "{}");
        mgr.mark_manual_stop("inst-1");
        let inc = mgr.handle_maa_event("inst-1", "Tasker.Task.Failed", r#"{"task_id":600}"#);
        assert!(inc.is_none());
        assert_eq!(mgr.state.incidents.len(), 0);

        // 2. 按羁绊规则停止（明确携带目标 reason=bond_max）绝不报错
        mgr.start_run("inst-1", Some(700), "终章", "{}");
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Succeeded",
            r#"{"task_id":701,"node_details":{"name":"结算-羁绊满停止"},"reco_details":{"detail":{"reason":"bond_max"}}}"#,
        );
        let inc2 = mgr.handle_maa_event("inst-1", "Tasker.Task.Failed", r#"{"task_id":700}"#);
        assert!(inc2.is_none());
        assert_eq!(mgr.state.incidents.len(), 0);

        // 2b. 羁绊检查无法确认（bond_check_unconfirmed）绝不能被吞掉为正常停机
        mgr.start_run("inst-1", Some(710), "终章", "{}");
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Succeeded",
            r#"{"task_id":711,"node_details":{"name":"结算-羁绊满停止"},"reco_details":{"detail":{"reason":"bond_check_unconfirmed"}}}"#,
        );
        let inc2b = mgr.handle_maa_event("inst-1", "Tasker.Task.Failed", r#"{"task_id":710}"#);
        assert!(inc2b.is_some());
        assert_eq!(mgr.state.incidents.len(), 1);
        mgr.state.incidents.clear();

        // 3. 正常查找指定助战（有取帧/识别证据）不触发疑似卡住
        mgr.start_run("inst-1", Some(800), "终章", "{}");
        assert!(mgr.state.active_run.as_ref().unwrap().capture_status.contains("未知"));
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.Recognition.Succeeded",
            r#"{"task_id":801,"node_details":{"name":"Chaldea助战action"}}"#,
        );
        assert_eq!(mgr.state.active_run.as_ref().unwrap().capture_status, CAPTURE_OBSERVED);
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Starting",
            r#"{"task_id":801,"node_details":{"name":"Chaldea助战action"}}"#,
        );
        mgr.state.active_run.as_mut().unwrap().last_distinct_progress_mono =
            Some(Instant::now() - Duration::from_secs(300));
        mgr.state.active_run.as_mut().unwrap().last_progress_mono =
            Some(Instant::now() - Duration::from_secs(300));
        assert!(mgr.check_suspected_stall().is_none());

        // 4. 「羁绊换人-等待助战」属于列表加载过渡等待，绝不被排除在停滞检测外
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Starting",
            r#"{"task_id":802,"node_details":{"name":"羁绊换人-等待助战"}}"#,
        );
        assert!(!mgr.state.active_run.as_ref().unwrap().waiting_for_support);
        mgr.state.active_run.as_mut().unwrap().last_distinct_progress_mono =
            Some(Instant::now() - Duration::from_secs(180));
        let stall = mgr.check_suspected_stall();
        assert!(stall.is_some());
        assert_eq!(stall.unwrap().waiting_node, "羁绊换人-等待助战");
    }

    #[test]
    fn finale_return_home_failure_preserves_original_node_and_stage() {
        let dir = tempdir().unwrap();
        let mut mgr = BugReportManager::new_in_dir(dir.path().to_path_buf());
        mgr.start_run("inst-1", Some(1200), "终章", r#"{"原生自动战斗_多次入口":{"attach":{"battle_count":10}}}"#);
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Succeeded",
            r#"{"task_id":1201,"node_details":{"name":"终章-关闭从者仓满"}}"#,
        );
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.PipelineNode.Starting",
            r#"{"task_id":1202,"node_details":{"name":"回主界面"}}"#,
        );
        let _ = mgr.handle_maa_event(
            "inst-1",
            "Node.NextList.Failed",
            r#"{"task_id":1202,"node_details":{"name":"回主界面"}}"#,
        );
        // 外层任务终章失败时，原始失败节点仍必须保持「回主界面」而非被「终章」覆盖
        let inc = mgr
            .handle_maa_event("inst-1", "Tasker.Task.Failed", r#"{"task_id":1200}"#)
            .expect("should record failure");
        assert_eq!(inc.original_failed_node.as_deref(), Some("回主界面"));
        assert_eq!(inc.waiting_node, "回主界面");
        assert_eq!(inc.error_code, "FINALE_RETURN_HOME_FAILED");
        assert_eq!(inc.confirmed_stage.as_deref(), Some("返回主界面"));
    }

    #[test]
    fn callback_coalescing_keeps_intermediate_writes_fast() {
        let dir = tempdir().unwrap();
        let mut mgr = BugReportManager::new_in_dir(dir.path().to_path_buf());
        mgr.start_run("inst-1", Some(1300), "终章", "{}");
        let t0 = Instant::now();
        for idx in 0..200 {
            let node = if idx % 2 == 0 { "进本-选择助战" } else { "进本-队伍确认" };
            let _ = mgr.handle_maa_event(
                "inst-1",
                "Node.PipelineNode.Starting",
                &format!(r#"{{"task_id":1301,"node_details":{{"name":"{}"}}}}"#, node),
            );
        }
        let elapsed_ms = t0.elapsed().as_millis();
        // 200 次高频中间节点回调合并写盘后总耗时应远低于 500ms
        assert!(elapsed_ms < 500, "200 intermediate callbacks took {}ms", elapsed_ms);
    }

    #[test]
    fn consecutive_identical_errors_merge_count() {
        let dir = tempdir().unwrap();
        let mut mgr = BugReportManager::new_in_dir(dir.path().to_path_buf());
        for tid in [901, 902] {
            mgr.start_run("inst-1", Some(tid), "终章", "{}");
            let _ = mgr.handle_maa_event(
                "inst-1",
                "Node.PipelineNode.Succeeded",
                &format!(r#"{{"task_id":{},"node_details":{{"name":"终章-助战确认"}}}}"#, tid + 10),
            );
            let _ = mgr.handle_maa_event(
                "inst-1",
                "Node.PipelineNode.Starting",
                &format!(r#"{{"task_id":{},"node_details":{{"name":"进本-队伍确认"}}}}"#, tid + 10),
            );
            let inc = mgr.handle_maa_event("inst-1", "Tasker.Task.Failed", &format!(r#"{{"task_id":{}}}"#, tid));
            assert!(inc.is_some());
        }
        assert_eq!(mgr.state.incidents.len(), 1);
        assert_eq!(mgr.state.incidents[0].occurrence_count, 2);
    }

    #[test]
    fn log_rotation_caps_file_size() {
        let dir = tempdir().unwrap();
        let mut mgr = BugReportManager::new_in_dir(dir.path().to_path_buf());
        let big = "X".repeat((MAX_LOG_BYTES as usize) + 64);
        mgr.append_log_text(&big);
        mgr.append_log_text("second-entry\n");
        assert!(dir.path().join(format!("{}.1", BUG_LOG_FILENAME)).exists());
        let cur = fs::read_to_string(dir.path().join(BUG_LOG_FILENAME)).unwrap();
        assert_eq!(cur, "second-entry\n");
    }
}
