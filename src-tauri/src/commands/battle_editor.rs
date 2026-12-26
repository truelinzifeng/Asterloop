//! MaaFGO 编队与战斗编辑器本地服务管理与受限回环代理
//!
//! 职责边界：
//! 1. 只读扫描 `<exe_dir>/config/Battle/*.json`，向前端提供方案摘要与内容哈希；
//! 2. 复用已通过身份核验的本地 `maafgo-battle-editor` 服务，或按需调用原版 `launcher.py --no-browser` 启动；
//! 3. 启动仅监听 `127.0.0.1:0` 且硬编码转发至 `127.0.0.1:18765` 的本地代理，仅放宽同机 MXU 嵌入所需的
//!    `frame-ancestors` 并注入只读事件桥（监听打开指定文件、保存结果与未保存脏状态），不向网页开放任何本机命令；
//! 4. 退出时仅优雅关闭由本应用启动的编辑服务，不干扰或强杀外部已有进程。

use std::path::Path;
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

use axum::{
    body::{to_bytes, Body},
    extract::Request,
    http::{header, HeaderName, HeaderValue, StatusCode},
    response::Response,
    Router,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;

use super::utils::get_exe_directory;

const EDITOR_PORT: u16 = 18765;
const SERVICE_NAME: &str = "maafgo-battle-editor";
const PROTOCOL_VERSION: i64 = 1;
const MAX_PROXY_BODY_BYTES: usize = 64 * 1024 * 1024;

/// 仅在 MXU 内嵌模式（?mxu_embed=1）注入的紧凑布局样式：
/// 不使用全局缩放，不改独立浏览器版；回收顶栏、分区头与过长立绘高度，使 1440x900 一屏完整看到六槽位、助战、技能、礼装与保存入口。
const EMBED_COMPACT_CSS: &str = r#"
.topbar { height: 50px !important; min-height: 50px !important; padding: 0 18px !important; gap: 14px !important; }
.topbar .brand img, .topbar .brand svg { width: 26px !important; height: 26px !important; }
.topbar .brand-sub, .topbar .document-subtitle { display: none !important; }
.main-nav { height: 42px !important; padding: 0 18px !important; }
.workspace, main { padding-top: 12px !important; padding-bottom: 14px !important; }
.section-eyebrow, .eyebrow { display: none !important; }
.fgo-party-groups { margin-bottom: 6px !important; gap: 10px !important; }
.fgo-party-grid { gap: 10px !important; }
.fgo-card-order { height: 28px !important; font-size: 12px !important; }
.fgo-portrait { aspect-ratio: 4 / 3.35 !important; max-height: 162px !important; }
.fgo-portrait img { object-fit: cover !important; object-position: center 18% !important; }
.fgo-servant-name { font-size: 13px !important; line-height: 1.45 !important; }
.fgo-member-stats { line-height: 1.35 !important; gap: 10px !important; }
.fgo-card-skills { gap: 4px !important; margin-top: 4px !important; }
.fgo-card-equips { min-height: 82px !important; padding: 6px !important; gap: 4px !important; }
.fgo-equip-button { padding: 4px !important; gap: 3px !important; }
.app-footer { padding: 6px 18px !important; }
"#;

/// 注入到代理 HTML 中的轻量桥接脚本：
/// - 读取 `?mxu_open=<filename>` 与 `?mxu_tab=team|turns|save`（或响应 `mxu-open-battle` 消息），按精确文件名定位打开并切至目标页签；
/// - 拦截对 `/api/battles` 的保存响应（仅成功时），通知父窗口最新保存文件名与哈希；
/// - 观察 `.document-title` 中的「未保存」徽标变化，通知父窗口脏状态。
const BRIDGE_SCRIPT_BODY: &str = r#"(function(){
  if (window.__MXU_EDITOR_BRIDGE__) return;
  window.__MXU_EDITOR_BRIDGE__ = true;
  var post = function(payload){
    try { if (window.parent && window.parent !== window) window.parent.postMessage(payload, '*'); } catch(_) {}
  };
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function(input, init){
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var method = ((init && init.method) || (typeof input !== 'string' && input && input.method) || 'GET').toUpperCase();
      var p = origFetch(input, init);
      if ((method === 'PUT' || method === 'POST') && url.indexOf('/api/battles') !== -1) {
        p.then(function(res){
          if (!res || !res.ok) return;
          return res.clone().json().then(function(body){
            if (body && typeof body.name === 'string') {
              post({ type: 'maafgo-editor-saved', filename: body.name, hash: body.hash || '', path: body.path || '', isCreate: method === 'POST' });
            }
          }).catch(function(){});
        }).catch(function(){});
      }
      return p;
    };
  }
  var lastDirty = null;
  var lastSubtitle = '';
  var reportState = function(){
    var dirty = !!document.querySelector('.document-title .chip.amber');
    var subEl = document.querySelector('.document-subtitle');
    var subtitle = subEl ? (subEl.textContent || '').trim() : '';
    if (dirty !== lastDirty || subtitle !== lastSubtitle) {
      lastDirty = dirty;
      lastSubtitle = subtitle;
      post({ type: 'maafgo-editor-state', dirty: dirty, subtitle: subtitle });
    }
  };
  var switchToTab = function(tabKey){
    if (!tabKey) return;
    var labels = { team: '编队配置', turns: '回合逻辑', save: '检查与保存' };
    var want = labels[tabKey] || tabKey;
    var tries = 0;
    var t = setInterval(function(){
      tries++;
      var btns = Array.prototype.slice.call(document.querySelectorAll('.main-nav button, nav button'));
      var target = btns.find(function(b){ return (b.textContent || '').indexOf(want) !== -1; });
      if (target) {
        clearInterval(t);
        target.click();
      } else if (tries > 25) {
        clearInterval(t);
      }
    }, 140);
  };
  var openByFilename = function(filename, tabAfter){
    if (!filename) return;
    var attempts = 0;
    var openedModal = false;
    var timer = setInterval(function(){
      attempts++;
      if (attempts > 80) {
        clearInterval(timer);
        post({ type: 'maafgo-editor-open-result', filename: filename, ok: false, reason: 'timeout' });
        return;
      }
      var list = document.querySelector('.battle-library-body .library-list');
      if (!list) {
        var brand = document.querySelector('button.brand');
        if (brand && !openedModal) {
          openedModal = true;
          brand.click();
        }
        return;
      }
      var items = Array.prototype.slice.call(list.querySelectorAll('.library-item'));
      var prefix = filename + ' · ';
      var exact = items.find(function(item){
        var info = item.querySelector('.library-info span');
        var text = info ? (info.textContent || '').trim() : '';
        return text.indexOf(prefix) === 0 || text === filename;
      });
      if (exact) {
        var btn = exact.querySelector('button.battle-library-open');
        if (btn && !btn.disabled) {
          clearInterval(timer);
          btn.click();
          if (tabAfter) setTimeout(function(){ switchToTab(tabAfter); }, 320);
          post({ type: 'maafgo-editor-open-result', filename: filename, ok: true });
        }
      } else if (attempts > 16 && !document.querySelector('.battle-library-spinner')) {
        clearInterval(timer);
        post({ type: 'maafgo-editor-open-result', filename: filename, ok: false, reason: 'not_found' });
      }
    }, 150);
  };
  var openNewBattle = function(){
    var attempts = 0;
    var openedModal = false;
    var timer = setInterval(function(){
      attempts++;
      if (attempts > 60) { clearInterval(timer); return; }
      var toolbar = document.querySelector('.battle-library-body .library-toolbar');
      if (!toolbar) {
        var brand = document.querySelector('button.brand');
        if (brand && !openedModal) { openedModal = true; brand.click(); }
        return;
      }
      var btns = Array.prototype.slice.call(toolbar.querySelectorAll('button'));
      var newBtn = btns.find(function(b){ return (b.textContent || '').indexOf('新建方案') !== -1; });
      if (newBtn && !newBtn.disabled) {
        clearInterval(timer);
        newBtn.click();
        post({ type: 'maafgo-editor-open-result', filename: '__new__', ok: true });
      }
    }, 150);
  };
  window.addEventListener('message', function(ev){
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'mxu-open-battle' && typeof msg.filename === 'string') {
      if (msg.filename === '__new__') openNewBattle();
      else openByFilename(msg.filename, msg.tab || '');
    } else if (msg.type === 'mxu-switch-tab' && typeof msg.tab === 'string') {
      switchToTab(msg.tab);
    } else if (msg.type === 'mxu-sync-theme' && (msg.theme === 'light' || msg.theme === 'dark')) {
      try {
        localStorage.setItem('maafgo-editor-theme-v2', msg.theme);
        document.documentElement.setAttribute('data-theme', msg.theme);
      } catch(_) {}
    }
  });
  var boot = function(){
    reportState();
    var obs = new MutationObserver(reportState);
    if (document.body) obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    var params = new URLSearchParams(window.location.search);
    var target = params.get('mxu_open');
    var targetTab = params.get('mxu_tab') || '';
    if (target) {
      var waitReady = 0;
      var readyTimer = setInterval(function(){
        waitReady++;
        var ok = !!document.querySelector('button.brand') && (document.body.innerText || '').indexOf('正在连接') === -1;
        if (ok || waitReady > 50) {
          clearInterval(readyTimer);
          if (target === '__new__') openNewBattle();
          else openByFilename(target, targetTab);
        }
      }, 180);
    } else if (targetTab) {
      setTimeout(function(){ switchToTab(targetTab); }, 500);
    }
    post({ type: 'maafgo-editor-ready' });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleSchemeSlot {
    pub index: usize,
    pub role: String,
    pub svt_id: Option<i64>,
    pub equip_id: Option<i64>,
    pub equip2_id: Option<i64>,
    pub equip_limit_break: bool,
    pub is_support: bool,
    pub is_grand: bool,
    pub skill_lvs: Vec<i64>,
    pub lv: Option<i64>,
    pub td_lv: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleSchemeSummary {
    pub filename: String,
    pub display_name: String,
    pub turn_count: usize,
    pub extra_turn_count: usize,
    pub frontline_count: usize,
    pub backline_count: usize,
    pub servant_ids: Vec<Option<i64>>,
    pub slots: Vec<BattleSchemeSlot>,
    pub has_support: bool,
    pub support_is_grand: bool,
    pub support_slot_index: Option<usize>,
    pub support_summary: Option<String>,
    pub has_bond_rotation: bool,
    pub bond_rotation_triggers: Vec<String>,
    pub bond_rotation_candidate_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bond_rotation_raw: Option<serde_json::Value>,
    pub has_advanced_strategy: bool,
    pub advanced_strategy_summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub advanced_strategy_raw: Option<serde_json::Value>,
    pub mystic_code_id: Option<i64>,
    pub mystic_code_level: Option<i64>,
    pub modified_ms: u64,
    pub content_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parse_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleEditorSession {
    pub proxy_url: String,
    pub direct_url: String,
    pub project_id: String,
    pub pid: u32,
    pub port: u16,
    pub proxy_port: u16,
    pub reused: bool,
    pub owned_by_us: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleEditorStatus {
    pub running: bool,
    pub verified: bool,
    pub pid: Option<u32>,
    pub owned_by_us: bool,
    pub proxy_port: Option<u16>,
    pub direct_url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Default)]
struct ManagedEditorState {
    owned_by_us: bool,
    pid: Option<u32>,
    project_id: Option<String>,
    proxy_port: Option<u16>,
}

struct EditorManager {
    op_lock: Mutex<()>,
    state: Mutex<ManagedEditorState>,
    client: reqwest::Client,
}

static MANAGER: OnceLock<Arc<EditorManager>> = OnceLock::new();

fn manager() -> Arc<EditorManager> {
    MANAGER
        .get_or_init(|| {
            let client = reqwest::Client::builder()
                .no_proxy()
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(20))
                .build()
                .expect("failed to build loopback reqwest client");
            Arc::new(EditorManager {
                op_lock: Mutex::new(()),
                state: Mutex::new(ManagedEditorState::default()),
                client,
            })
        })
        .clone()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn canonical_norm(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = resolved.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        s.trim_start_matches(r"\\?\").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        s
    }
}

fn same_installation(a: &Path, b: &Path) -> bool {
    canonical_norm(a) == canonical_norm(b)
}

fn summarize_battle_file(path: &Path, filename: String) -> BattleSchemeSummary {
    let modified_ms = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let stem = Path::new(&filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&filename)
        .to_string();

    let empty_slots = || -> Vec<BattleSchemeSlot> {
        (0..6)
            .map(|idx| BattleSchemeSlot {
                index: idx,
                role: if idx < 3 {
                    "front".to_string()
                } else {
                    "back".to_string()
                },
                svt_id: None,
                equip_id: None,
                equip2_id: None,
                equip_limit_break: false,
                is_support: false,
                is_grand: false,
                skill_lvs: vec![],
                lv: None,
                td_lv: None,
            })
            .collect()
    };

    let raw = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) => {
            return BattleSchemeSummary {
                filename,
                display_name: stem,
                turn_count: 0,
                extra_turn_count: 0,
                frontline_count: 0,
                backline_count: 0,
                servant_ids: vec![None; 6],
                slots: empty_slots(),
                has_support: false,
                support_is_grand: false,
                support_slot_index: None,
                support_summary: None,
                has_bond_rotation: false,
                bond_rotation_triggers: vec![],
                bond_rotation_candidate_count: 0,
                bond_rotation_raw: None,
                has_advanced_strategy: false,
                advanced_strategy_summary: None,
                advanced_strategy_raw: None,
                mystic_code_id: None,
                mystic_code_level: None,
                modified_ms,
                content_hash: String::new(),
                parse_error: Some(format!("读取失败: {err}")),
            };
        }
    };

    let content_hash = sha256_hex(&raw);
    let text = String::from_utf8_lossy(&raw);
    let trimmed = text.trim_start_matches('\u{feff}');
    let data: serde_json::Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(err) => {
            return BattleSchemeSummary {
                filename,
                display_name: stem,
                turn_count: 0,
                extra_turn_count: 0,
                frontline_count: 0,
                backline_count: 0,
                servant_ids: vec![None; 6],
                slots: empty_slots(),
                has_support: false,
                support_is_grand: false,
                support_slot_index: None,
                support_summary: None,
                has_bond_rotation: false,
                bond_rotation_triggers: vec![],
                bond_rotation_candidate_count: 0,
                bond_rotation_raw: None,
                has_advanced_strategy: false,
                advanced_strategy_summary: None,
                advanced_strategy_raw: None,
                mystic_code_id: None,
                mystic_code_level: None,
                modified_ms,
                content_hash,
                parse_error: Some(format!("JSON 格式错误: {err}")),
            };
        }
    };

    let team = data.get("team").and_then(|v| v.as_object());
    let display_name = team
        .and_then(|t| t.get("name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or(stem);

    let mystic_code_id = team
        .and_then(|t| t.get("mysticCode"))
        .and_then(|mc| {
            mc.get("mysticCodeId")
                .or_else(|| mc.get("id"))
                .and_then(|v| v.as_i64())
        });
    let mystic_code_level = team
        .and_then(|t| t.get("mysticCode"))
        .and_then(|mc| mc.get("level").and_then(|v| v.as_i64()));

    let front = team
        .and_then(|t| t.get("onFieldSvts"))
        .and_then(|v| v.as_array());
    let back = team
        .and_then(|t| t.get("backupSvts").or_else(|| t.get("subSvts")))
        .and_then(|v| v.as_array());

    let mut frontline_count = 0usize;
    let mut backline_count = 0usize;
    let mut servant_ids: Vec<Option<i64>> = Vec::with_capacity(6);
    let mut slots: Vec<BattleSchemeSlot> = Vec::with_capacity(6);
    let mut has_support = false;
    let mut support_is_grand = false;
    let mut support_slot_index: Option<usize> = None;
    let mut support_parts: Vec<String> = Vec::new();

    let inspect_slot = |slot_idx: usize,
                        role: &str,
                        slot: Option<&serde_json::Value>,
                        count: &mut usize,
                        servant_ids: &mut Vec<Option<i64>>,
                        slots: &mut Vec<BattleSchemeSlot>,
                        has_support: &mut bool,
                        support_is_grand: &mut bool,
                        support_slot_index: &mut Option<usize>,
                        support_parts: &mut Vec<String>| {
        if let Some(obj) = slot.and_then(|v| v.as_object()) {
            let svt_id = obj.get("svtId").and_then(|v| v.as_i64());
            let equip1_obj = obj.get("equip1").and_then(|v| v.as_object());
            let equip_id = equip1_obj
                .and_then(|e| e.get("id").and_then(|v| v.as_i64()))
                .or_else(|| obj.get("equipId").and_then(|v| v.as_i64()));
            let equip2_id = obj
                .get("equip2")
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_i64());
            let equip_limit_break = equip1_obj
                .and_then(|e| e.get("limitBreak").and_then(|v| v.as_bool()))
                .unwrap_or(false);
            let is_sup = obj
                .get("supportType")
                .and_then(|v| v.as_str())
                .map(|s| s != "none" && !s.is_empty())
                .unwrap_or(false)
                || obj
                    .get("isSupport")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
            let is_grand = obj
                .get("grandSvt")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let skill_lvs: Vec<i64> = obj
                .get("skillLvs")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_i64()).collect())
                .unwrap_or_default();
            let lv = obj.get("lv").and_then(|v| v.as_i64());
            let td_lv = obj.get("tdLv").and_then(|v| v.as_i64());

            if svt_id.is_some() || is_sup {
                *count += 1;
            }
            servant_ids.push(svt_id);
            slots.push(BattleSchemeSlot {
                index: slot_idx,
                role: role.to_string(),
                svt_id,
                equip_id,
                equip2_id,
                equip_limit_break,
                is_support: is_sup,
                is_grand,
                skill_lvs,
                lv,
                td_lv,
            });
            if is_sup {
                *has_support = true;
                *support_slot_index = Some(slot_idx);
                if is_grand {
                    *support_is_grand = true;
                }
                if let Some(id) = svt_id {
                    support_parts.push(format!("从者 #{id}"));
                } else {
                    support_parts.push("不限从者".to_string());
                }
                if equip_id.is_some()
                    || obj
                        .get("equipRequirements")
                        .and_then(|v| v.as_array())
                        .is_some_and(|a| !a.is_empty())
                {
                    support_parts.push(if equip_limit_break {
                        "满破礼装".to_string()
                    } else {
                        "含礼装要求".to_string()
                    });
                }
            }
        } else {
            servant_ids.push(None);
            slots.push(BattleSchemeSlot {
                index: slot_idx,
                role: role.to_string(),
                svt_id: None,
                equip_id: None,
                equip2_id: None,
                equip_limit_break: false,
                is_support: false,
                is_grand: false,
                skill_lvs: vec![],
                lv: None,
                td_lv: None,
            });
        }
    };

    for idx in 0..3 {
        inspect_slot(
            idx,
            "front",
            front.and_then(|a| a.get(idx)),
            &mut frontline_count,
            &mut servant_ids,
            &mut slots,
            &mut has_support,
            &mut support_is_grand,
            &mut support_slot_index,
            &mut support_parts,
        );
    }
    for idx in 0..3 {
        inspect_slot(
            idx + 3,
            "back",
            back.and_then(|a| a.get(idx)),
            &mut backline_count,
            &mut servant_ids,
            &mut slots,
            &mut has_support,
            &mut support_is_grand,
            &mut support_slot_index,
            &mut support_parts,
        );
    }

    let mut turn_count = 0usize;
    let mut extra_turn_count = 0usize;
    if let Some(actions) = data.get("actions").and_then(|v| v.as_array()) {
        for item in actions {
            if item.get("type").and_then(|v| v.as_str()) == Some("attack") {
                turn_count += 1;
                if let Some(extras) = item.get("maaExtraTurns").and_then(|v| v.as_array()) {
                    extra_turn_count += extras.len();
                }
            }
        }
    }

    // 严格按上游 agent/battle/data/chaldea_roster.py rotation_enabled() 语义解析羁绊换人：
    // 必须 enabled=true 且至少启用 replaceMax 或 replaceNine 且配置了有效候选 servantIds 才视为生效。
    let mut has_bond_rotation = false;
    let mut bond_rotation_triggers: Vec<String> = Vec::new();
    let mut bond_rotation_candidate_count: usize = 0;
    if let Some(br) = data
        .get("maaBondRotation")
        .or_else(|| team.and_then(|t| t.get("maaBondRotation")))
        .and_then(|v| v.as_object())
    {
        let enabled = br.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
        let replace_max = br
            .get("replaceMax")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let replace_nine = br
            .get("replaceNine")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let replace_levels: Vec<i64> = br
            .get("replaceLevels")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.as_i64())
                    .filter(|lv| (9..=15).contains(lv))
                    .collect()
            })
            .unwrap_or_default();
        let valid_candidates = br
            .get("servantIds")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|item| item.as_i64().map(|id| id > 0).unwrap_or(false))
                    .count()
            })
            .unwrap_or(0);
        bond_rotation_candidate_count = valid_candidates;
        if enabled && (replace_max || replace_nine || !replace_levels.is_empty()) && valid_candidates > 0 {
            has_bond_rotation = true;
            if replace_max {
                bond_rotation_triggers.push("max".to_string());
            }
            if replace_nine {
                bond_rotation_triggers.push("nine".to_string());
            }
            for lv in replace_levels {
                if lv == 9 && replace_nine {
                    continue;
                }
                bond_rotation_triggers.push(format!("lv{lv}"));
            }
        }
    }

    // 严格按上游 agent/battle/core/advanced_strategy.py 语义解析高级策略：
    // 仅识别真实字段 preset / fillPriority / openingHand（带有效 servantId 或 servantSlot），忽略历史非法自造字段。
    let mut has_advanced_strategy = false;
    let mut advanced_strategy_summary: Option<String> = None;
    if let Some(adv) = data.get("maaAdvancedStrategy").and_then(|v| v.as_object()) {
        let mut notes: Vec<String> = Vec::new();
        if let Some(preset) = adv.get("preset").and_then(|v| v.as_str()) {
            let label = match preset {
                "balanced" => Some("均衡"),
                "mighty" => Some("Mighty"),
                "brave" => Some("Brave"),
                "np" => Some("NP回收"),
                "stars" => Some("产星"),
                "same_color" => Some("同色"),
                "legacy" => Some("经典"),
                _ => None,
            };
            if let Some(l) = label {
                notes.push(format!("补牌:{l}"));
            }
        }
        if let Some(prio) = adv.get("fillPriority").and_then(|v| v.as_str()) {
            if prio == "servant" {
                notes.push("优先从者".to_string());
            } else if prio == "chain" {
                notes.push("优先连携".to_string());
            }
        }
        if let Some(oh) = adv.get("openingHand").and_then(|v| v.as_object()) {
            let oh_enabled = oh.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let has_svt = oh
                .get("servantId")
                .and_then(|v| v.as_i64())
                .map(|id| id > 0)
                .unwrap_or(false);
            let has_slot = oh
                .get("servantSlot")
                .and_then(|v| v.as_i64())
                .map(|s| (1..=3).contains(&s))
                .unwrap_or(false);
            if oh_enabled && (has_svt || has_slot) {
                notes.push("开局等牌".to_string());
            }
        }
        if !notes.is_empty() {
            has_advanced_strategy = true;
            advanced_strategy_summary = Some(notes.join(" · "));
        }
    }

    let support_summary = if has_support {
        let prefix = if support_is_grand { "冠位助战" } else { "好友助战" };
        if support_parts.is_empty() {
            Some(prefix.to_string())
        } else {
            Some(format!("{prefix}（{}）", support_parts.join(" / ")))
        }
    } else {
        None
    };

    let bond_rotation_raw = data
        .get("maaBondRotation")
        .or_else(|| team.and_then(|t| t.get("maaBondRotation")))
        .cloned();
    let advanced_strategy_raw = data.get("maaAdvancedStrategy").cloned();

    BattleSchemeSummary {
        filename,
        display_name,
        turn_count,
        extra_turn_count,
        frontline_count,
        backline_count,
        servant_ids,
        slots,
        has_support,
        support_is_grand,
        support_slot_index,
        support_summary,
        has_bond_rotation,
        bond_rotation_triggers,
        bond_rotation_candidate_count,
        bond_rotation_raw,
        has_advanced_strategy,
        advanced_strategy_summary,
        advanced_strategy_raw,
        mystic_code_id,
        mystic_code_level,
        modified_ms,
        content_hash,
        parse_error: None,
    }
}

pub fn list_battle_schemes_impl() -> Result<Vec<BattleSchemeSummary>, String> {
    let exe_dir = get_exe_directory()?;
    let battle_dir = exe_dir.join("config").join("Battle");
    if !battle_dir.exists() {
        return Ok(Vec::new());
    }
    let canonical_dir = std::fs::canonicalize(&battle_dir).unwrap_or_else(|_| battle_dir.clone());
    let entries = std::fs::read_dir(&battle_dir)
        .map_err(|e| format!("读取方案目录失败 [{}]: {}", battle_dir.display(), e))?;

    let mut list = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            if let Ok(target) = std::fs::canonicalize(&path) {
                if !target.starts_with(&canonical_dir) || !target.is_file() {
                    continue;
                }
            } else {
                continue;
            }
        } else if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.to_lowercase().ends_with(".json") || name.starts_with('.') {
            continue;
        }
        list.push(summarize_battle_file(&path, name.to_string()));
    }

    list.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.filename.cmp(&b.filename))
    });
    Ok(list)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HealthPayload {
    service: Option<String>,
    protocol_version: Option<i64>,
    project_root: Option<String>,
    project_id: Option<String>,
    pid: Option<u32>,
}

async fn check_editor_health(
    client: &reqwest::Client,
    expected_root: &Path,
) -> Result<Option<HealthPayload>, String> {
    let url = format!("http://127.0.0.1:{EDITOR_PORT}/health");
    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    if !resp.status().is_success() {
        return Err(format!(
            "端口 {EDITOR_PORT} 返回异常状态 ({})，无法确认是 MaaFGO 编队编辑器。",
            resp.status()
        ));
    }
    let payload: HealthPayload = resp
        .json()
        .await
        .map_err(|_| format!("端口 {EDITOR_PORT} 被其他服务占用，未返回兼容的编辑器身份。"))?;
    if payload.service.as_deref() != Some(SERVICE_NAME)
        || payload.protocol_version != Some(PROTOCOL_VERSION)
    {
        return Err(format!("端口 {EDITOR_PORT} 上的服务不是兼容的 MaaFGO 编队编辑器。"));
    }
    let Some(actual_root) = payload.project_root.as_deref() else {
        return Err("编辑器未返回有效安装目录。".to_string());
    };
    if !same_installation(Path::new(actual_root), expected_root) {
        return Err(format!(
            "端口 {EDITOR_PORT} 正服务于另一份 MaaFGO（{actual_root}），为防写错目录已拒绝自动接管。"
        ));
    }
    Ok(Some(payload))
}

fn python_is_312_plus(program: &str, prefix_args: &[&str]) -> bool {
    let mut cmd = Command::new(program);
    cmd.args(prefix_args);
    cmd.args([
        "-c",
        "import sys; sys.exit(0 if sys.version_info >= (3, 12) else 2)",
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

pub(super) fn resolve_editor_python(exe_dir: &Path) -> Result<(String, Vec<String>), String> {
    let mut candidates: Vec<(String, Vec<String>)> = Vec::new();

    #[cfg(windows)]
    {
        let bundled = exe_dir.join("python").join("python.exe");
        if bundled.is_file() {
            candidates.push((bundled.to_string_lossy().to_string(), vec![]));
        }
    }

    // 优先尝试 interface.json 中配置的 agent.child_exec（兼容开发/虚拟环境）
    let interface_path = exe_dir.join("interface.json");
    if let Ok(content) = std::fs::read_to_string(&interface_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
            if let Some(exec) = val
                .get("agent")
                .and_then(|a| a.get("child_exec"))
                .and_then(|v| v.as_str())
            {
                let p = Path::new(exec);
                if p.is_file() {
                    candidates.push((exec.to_string(), vec![]));
                }
            }
        }
    }

    #[cfg(windows)]
    {
        for rel in [r".venv\Scripts\python.exe", r"venv\Scripts\python.exe"] {
            let p = exe_dir.join(rel);
            if p.is_file() {
                candidates.push((p.to_string_lossy().to_string(), vec![]));
            }
        }
        candidates.push(("py".to_string(), vec!["-3.12".to_string()]));
        candidates.push(("py".to_string(), vec!["-3".to_string()]));
        candidates.push(("python".to_string(), vec![]));
    }

    #[cfg(not(windows))]
    {
        for rel in [".venv/bin/python", "venv/bin/python"] {
            let p = exe_dir.join(rel);
            if p.is_file() {
                candidates.push((p.to_string_lossy().to_string(), vec![]));
            }
        }
        candidates.push(("python3".to_string(), vec![]));
        candidates.push(("python".to_string(), vec![]));
    }

    for (prog, prefix) in candidates {
        let prefix_refs: Vec<&str> = prefix.iter().map(String::as_str).collect();
        if python_is_312_plus(&prog, &prefix_refs) {
            return Ok((prog, prefix));
        }
    }

    Err("未找到可用的 Python 3.12+ 运行环境，无法启动编队编辑器。请确认完整包内 python 目录或本地 Python 3.12+ 环境。".to_string())
}

fn rewrite_csp_for_embed(original: &str, script_sha256_b64: &str) -> String {
    let mut rewritten = original.replace(
        "frame-ancestors 'none'",
        "frame-ancestors 'self' http://localhost:* http://127.0.0.1:* tauri://localhost https://tauri.localhost http://tauri.localhost",
    );
    let sha_token = format!("'sha256-{script_sha256_b64}'");
    if rewritten.contains("script-src 'self'") {
        rewritten = rewritten.replace(
            "script-src 'self'",
            &format!("script-src 'self' {sha_token}"),
        );
    }
    rewritten
}

async fn handle_editor_proxy(req: Request) -> Response {
    let mgr = manager();
    let method = req.method().clone();
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/");
    let is_embed_compact = path_and_query.contains("mxu_embed=1");
    let upstream_url = format!("http://127.0.0.1:{EDITOR_PORT}{path_and_query}");

    let req_method = match reqwest::Method::from_bytes(method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            return Response::builder()
                .status(StatusCode::METHOD_NOT_ALLOWED)
                .body(Body::from("Unsupported method"))
                .unwrap();
        }
    };

    let mut upstream_req = mgr.client.request(req_method, &upstream_url);
    upstream_req = upstream_req.header("Host", format!("127.0.0.1:{EDITOR_PORT}"));
    upstream_req = upstream_req.header("Sec-Fetch-Site", "same-origin");

    let req_headers = req.headers().clone();
    for (name, value) in &req_headers {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host" | "origin" | "referer" | "sec-fetch-site" | "connection" | "content-length" | "accept-encoding"
        ) {
            continue;
        }
        if let Ok(v) = value.to_str() {
            upstream_req = upstream_req.header(name.as_str(), v);
        }
    }
    if req_headers.contains_key(header::ORIGIN) {
        upstream_req = upstream_req.header("Origin", format!("http://127.0.0.1:{EDITOR_PORT}"));
    }

    let body_bytes = match to_bytes(req.into_body(), MAX_PROXY_BODY_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return Response::builder()
                .status(StatusCode::PAYLOAD_TOO_LARGE)
                .body(Body::from("Payload too large"))
                .unwrap();
        }
    };
    if !body_bytes.is_empty() {
        upstream_req = upstream_req.body(body_bytes);
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(err) => {
            return Response::builder()
                .status(StatusCode::BAD_GATEWAY)
                .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(Body::from(format!("编队编辑器本地服务暂不可达：{err}")))
                .unwrap();
        }
    };

    let status = StatusCode::from_u16(upstream_resp.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let resp_headers = upstream_resp.headers().clone();
    let content_type = resp_headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let is_html = content_type.starts_with("text/html");
    let raw_body = upstream_resp.bytes().await.unwrap_or_default();

    let (final_body, script_hash_b64) = if is_html {
        let html = String::from_utf8_lossy(&raw_body);
        let digest = Sha256::digest(BRIDGE_SCRIPT_BODY.as_bytes());
        let hash_b64 = base64::engine::general_purpose::STANDARD.encode(digest);
        let style_tag = if is_embed_compact {
            format!("<style id=\"mxu-embed-compact-style\">{EMBED_COMPACT_CSS}</style>")
        } else {
            String::new()
        };
        let script_tag = format!("<script>{BRIDGE_SCRIPT_BODY}</script>");
        let mut patched = if !style_tag.is_empty() {
            if let Some(idx) = html.rfind("</head>") {
                format!("{}{style_tag}{}", &html[..idx], &html[idx..])
            } else {
                format!("{style_tag}{html}")
            }
        } else {
            html.into_owned()
        };
        patched = if let Some(idx) = patched.rfind("</body>") {
            format!("{}{script_tag}{}", &patched[..idx], &patched[idx..])
        } else {
            format!("{patched}{script_tag}")
        };
        (patched.into_bytes(), Some(hash_b64))
    } else {
        (raw_body.to_vec(), None)
    };

    let mut builder = Response::builder().status(status);
    for (name, value) in &resp_headers {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "content-length" | "connection" | "transfer-encoding" | "x-frame-options" | "cross-origin-resource-policy"
        ) {
            continue;
        }
        if lower == "content-security-policy" {
            if let Ok(csp) = value.to_str() {
                let hash = script_hash_b64.as_deref().unwrap_or("");
                let rewritten = rewrite_csp_for_embed(csp, hash);
                if let Ok(hv) = HeaderValue::from_str(&rewritten) {
                    builder = builder.header("content-security-policy", hv);
                }
            }
            continue;
        }
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(name.as_str().as_bytes()),
            HeaderValue::from_bytes(value.as_bytes()),
        ) {
            builder = builder.header(hn, hv);
        }
    }

    builder.body(Body::from(final_body)).unwrap()
}

async fn ensure_loopback_proxy() -> Result<u16, String> {
    let mgr = manager();
    {
        let guard = mgr.state.lock().await;
        if let Some(port) = guard.proxy_port {
            return Ok(port);
        }
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("启动编辑器本地嵌入代理失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地代理端口失败: {e}"))?
        .port();

    let router = Router::new().fallback(handle_editor_proxy);
    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, router).await {
            log::warn!("[battle_editor] 嵌入代理退出: {err}");
        }
    });

    let mut guard = mgr.state.lock().await;
    guard.proxy_port = Some(port);
    log::info!(
        "[battle_editor] 本地嵌入代理已就绪: http://127.0.0.1:{port} -> http://127.0.0.1:{EDITOR_PORT}"
    );
    Ok(port)
}

#[derive(Debug, Deserialize)]
struct LauncherOutput {
    url: String,
    pid: u32,
    reused: bool,
}

pub async fn ensure_battle_editor_impl(
    region: Option<String>,
) -> Result<BattleEditorSession, String> {
    let mgr = manager();
    let _op = mgr.op_lock.lock().await;
    let exe_dir = get_exe_directory()?;

    let clean_region = match region.as_deref() {
        Some("CN") => Some("CN".to_string()),
        Some("JP") => Some("JP".to_string()),
        _ => None,
    };

    // 1. 先检查端口 18765 是否已有已核验身份的本目录编辑服务
    if let Some(health) = check_editor_health(&mgr.client, &exe_dir).await? {
        let proxy_port = ensure_loopback_proxy().await?;
        let project_id = health.project_id.unwrap_or_default();
        let pid = health.pid.unwrap_or(0);
        let owned_by_us = {
            let mut st = mgr.state.lock().await;
            st.pid = Some(pid);
            st.project_id = Some(project_id.clone());
            st.owned_by_us
        };
        let mut query = format!("project={project_id}");
        if let Some(ref r) = clean_region {
            query.push_str(&format!("&region={r}"));
        }
        return Ok(BattleEditorSession {
            proxy_url: format!("http://127.0.0.1:{proxy_port}/?{query}"),
            direct_url: format!("http://127.0.0.1:{EDITOR_PORT}/?{query}"),
            project_id,
            pid,
            port: EDITOR_PORT,
            proxy_port,
            reused: true,
            owned_by_us,
        });
    }

    // 2. 按需通过原版 launcher.py --no-browser 启动本地编辑服务
    let launcher_path = exe_dir.join("agent").join("battle_editor").join("launcher.py");
    if !launcher_path.is_file() {
        return Err(format!(
            "缺少编队编辑器启动入口（{}），请确认完整 MaaFGO 目录。",
            launcher_path.display()
        ));
    }

    let exe_dir_clone = exe_dir.clone();
    let launcher_clone = launcher_path.clone();
    let region_clone = clean_region.clone();

    let launched: LauncherOutput = tokio::task::spawn_blocking(move || {
        let (python_prog, prefix_args) = resolve_editor_python(&exe_dir_clone)?;
        let mut cmd = Command::new(&python_prog);
        cmd.args(&prefix_args);
        cmd.args(["-X", "utf8"]);
        cmd.arg(&launcher_clone);
        cmd.args([
            "--no-browser",
            "--no-takeover",
            "--project-root",
            &exe_dir_clone.to_string_lossy(),
            "--port",
            &EDITOR_PORT.to_string(),
        ]);
        if let Some(r) = region_clone {
            cmd.args(["--region", &r]);
        }
        cmd.current_dir(&exe_dir_clone);
        cmd.env("PYTHONUTF8", "1");
        cmd.env("NO_PROXY", "localhost,127.0.0.1,::1");
        cmd.env("no_proxy", "localhost,127.0.0.1,::1");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }

        let output = cmd
            .output()
            .map_err(|e| format!("启动编队编辑器进程失败: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            return Err(if detail.is_empty() {
                format!("编队编辑器启动失败（退出码 {:?}）。", output.status.code())
            } else {
                detail
            });
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let last_line = stdout
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("");
        serde_json::from_str::<LauncherOutput>(last_line)
            .map_err(|e| format!("解析编队编辑器启动结果失败: {e}"))
    })
    .await
    .map_err(|e| format!("编队编辑器启动任务异常: {e}"))??;

    // 3. 再次核验 /health 就绪
    let health = check_editor_health(&mgr.client, &exe_dir)
        .await?
        .ok_or_else(|| "编队编辑器已启动但健康检查未响应，请稍后重试。".to_string())?;
    let project_id = health.project_id.unwrap_or_default();
    let proxy_port = ensure_loopback_proxy().await?;
    let owned_by_us = !launched.reused;

    {
        let mut st = mgr.state.lock().await;
        st.pid = Some(launched.pid);
        st.project_id = Some(project_id.clone());
        if owned_by_us {
            st.owned_by_us = true;
        }
    }

    let mut query = format!("project={project_id}");
    if let Some(ref r) = clean_region {
        query.push_str(&format!("&region={r}"));
    }

    let _ = launched.url;
    Ok(BattleEditorSession {
        proxy_url: format!("http://127.0.0.1:{proxy_port}/?{query}"),
        direct_url: format!("http://127.0.0.1:{EDITOR_PORT}/?{query}"),
        project_id,
        pid: launched.pid,
        port: EDITOR_PORT,
        proxy_port,
        reused: launched.reused,
        owned_by_us,
    })
}

pub async fn get_battle_editor_status_impl() -> BattleEditorStatus {
    let mgr = manager();
    let Ok(exe_dir) = get_exe_directory() else {
        return BattleEditorStatus {
            running: false,
            verified: false,
            pid: None,
            owned_by_us: false,
            proxy_port: None,
            direct_url: None,
            error: Some("无法解析程序目录".to_string()),
        };
    };

    let (owned_by_us, proxy_port) = {
        let st = mgr.state.lock().await;
        (st.owned_by_us, st.proxy_port)
    };

    match check_editor_health(&mgr.client, &exe_dir).await {
        Ok(Some(health)) => {
            let pid = health.pid;
            let project_id = health.project_id.unwrap_or_default();
            BattleEditorStatus {
                running: true,
                verified: true,
                pid,
                owned_by_us,
                proxy_port,
                direct_url: Some(format!("http://127.0.0.1:{EDITOR_PORT}/?project={project_id}")),
                error: None,
            }
        }
        Ok(None) => BattleEditorStatus {
            running: false,
            verified: false,
            pid: None,
            owned_by_us: false,
            proxy_port,
            direct_url: None,
            error: None,
        },
        Err(err) => BattleEditorStatus {
            running: true,
            verified: false,
            pid: None,
            owned_by_us: false,
            proxy_port,
            direct_url: None,
            error: Some(err),
        },
    }
}

pub async fn stop_battle_editor_impl(only_if_owned: bool) -> Result<bool, String> {
    let mgr = manager();
    let _op = mgr.op_lock.lock().await;
    let exe_dir = get_exe_directory()?;

    let owned = {
        let st = mgr.state.lock().await;
        st.owned_by_us
    };
    if only_if_owned && !owned {
        return Ok(false);
    }

    let Some(health) = check_editor_health(&mgr.client, &exe_dir).await? else {
        let mut st = mgr.state.lock().await;
        st.owned_by_us = false;
        st.pid = None;
        return Ok(false);
    };

    let project_id = health.project_id.unwrap_or_default();
    let session_resp = mgr
        .client
        .get(format!("http://127.0.0.1:{EDITOR_PORT}/api/session"))
        .header("Host", format!("127.0.0.1:{EDITOR_PORT}"))
        .header("X-Editor-Project", &project_id)
        .send()
        .await
        .map_err(|e| format!("获取编辑器会话失败: {e}"))?;
    let session_json: serde_json::Value = session_resp
        .json()
        .await
        .map_err(|e| format!("解析编辑器会话失败: {e}"))?;
    let Some(token) = session_json.get("token").and_then(|v| v.as_str()) else {
        return Err("编辑器会话未返回有效令牌".to_string());
    };

    let _ = mgr
        .client
        .post(format!("http://127.0.0.1:{EDITOR_PORT}/api/shutdown"))
        .header("Host", format!("127.0.0.1:{EDITOR_PORT}"))
        .header("Origin", format!("http://127.0.0.1:{EDITOR_PORT}"))
        .header("Sec-Fetch-Site", "same-origin")
        .header("X-Editor-Project", &project_id)
        .header("X-Editor-Token", token)
        .json(&serde_json::json!({}))
        .send()
        .await;

    let mut st = mgr.state.lock().await;
    st.owned_by_us = false;
    st.pid = None;
    Ok(true)
}

/// 应用退出时调用：仅关闭本应用启动的编队编辑器，绝不干扰外部已启动的编辑服务。
pub fn shutdown_managed_editor_on_exit() {
    let Some(mgr) = MANAGER.get() else {
        return;
    };
    let (owned, project_id) = match mgr.state.try_lock() {
        Ok(st) => (st.owned_by_us, st.project_id.clone()),
        Err(_) => return,
    };
    if !owned {
        return;
    }
    let Some(project_id) = project_id else {
        return;
    };

    let Ok(blocking) = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return;
    };

    if let Ok(resp) = blocking
        .get(format!("http://127.0.0.1:{EDITOR_PORT}/api/session"))
        .header("Host", format!("127.0.0.1:{EDITOR_PORT}"))
        .header("X-Editor-Project", &project_id)
        .send()
    {
        if let Ok(json) = resp.json::<serde_json::Value>() {
            if let Some(token) = json.get("token").and_then(|v| v.as_str()) {
                let _ = blocking
                    .post(format!("http://127.0.0.1:{EDITOR_PORT}/api/shutdown"))
                    .header("Host", format!("127.0.0.1:{EDITOR_PORT}"))
                    .header("Origin", format!("http://127.0.0.1:{EDITOR_PORT}"))
                    .header("Sec-Fetch-Site", "same-origin")
                    .header("X-Editor-Project", &project_id)
                    .header("X-Editor-Token", token)
                    .json(&serde_json::json!({}))
                    .send();
                log::info!("[battle_editor] 已在退出时优雅关闭由本应用启动的编队编辑服务");
            }
        }
    }
}

/// 安全读取 MaaFGO 图像资源（苹果道具 / 从者头像 / 礼装 / 御主礼装）：
/// 委托 `game_data::resolve_maafgo_asset_with_source`（本地随包 -> 区服磁盘缓存 -> 按需联网补图 -> 404）。
pub fn resolve_maafgo_asset_bytes(
    kind: &str,
    id: &str,
    region: Option<&str>,
) -> Option<(Vec<u8>, &'static str, &'static str)> {
    super::game_data::resolve_maafgo_asset_with_source(kind, false, id, region)
}

pub use super::game_data::{BattleCatalogItem, BattleDisplayCatalog};

pub fn get_battle_catalog_impl(region: Option<&str>) -> Result<BattleDisplayCatalog, String> {
    super::game_data::get_battle_catalog_for_region(region)
}

#[tauri::command]
pub fn list_battle_schemes() -> Result<Vec<BattleSchemeSummary>, String> {
    list_battle_schemes_impl()
}

#[tauri::command]
pub fn get_battle_catalog(region: Option<String>) -> Result<BattleDisplayCatalog, String> {
    get_battle_catalog_impl(region.as_deref())
}

#[tauri::command]
pub async fn get_maafgo_asset_data_url(
    kind: String,
    id: String,
    region: Option<String>,
    local_only: Option<bool>,
) -> Option<String> {
    tokio::task::spawn_blocking(move || {
        let (bytes, mime, _) = super::game_data::resolve_maafgo_asset_with_source(
            &kind, local_only.unwrap_or(false), &id, region.as_deref(),
        )?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        Some(format!("data:{mime};base64,{b64}"))
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn ensure_battle_editor(region: Option<String>) -> Result<BattleEditorSession, String> {
    ensure_battle_editor_impl(region).await
}

#[tauri::command]
pub async fn get_battle_editor_status() -> BattleEditorStatus {
    get_battle_editor_status_impl().await
}

#[tauri::command]
pub async fn stop_battle_editor() -> Result<bool, String> {
    stop_battle_editor_impl(true).await
}
