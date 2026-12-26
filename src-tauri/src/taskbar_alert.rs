//! 星回 Asterloop · Windows 任务栏红色故障提醒与独立居中故障弹窗管理
//!
//! 设计要点：
//! - 任务栏红色提醒绑定到真正拥有任务栏按钮的主窗口（`"main"`）：
//!   - 存在未读故障时，通过 Tauri `set_progress_bar`（底层调用 Windows `ITaskbarList3`
//!     的 `TBPF_ERROR` + 100% 可见进度值）让底部任务栏按钮呈现清晰错误红条，并叠加 32×32 红色感叹号图标；
//!   - 主窗口不在前台时仅短暂闪烁 3 次（`FlashWindowEx`），单靠闪烁不替代持久红条；
//!   - 未读故障优先级高于任务结束/空闲清理，确保任务结束回调不会抹掉未读红色；
//!   - 用户确认（「知道了」）后立即清除红色与红感叹号，并恢复实际运行进度或空闲状态；
//!   - 纯托盘模式（无任务栏按钮）下同步更新托盘提示并照常弹出独立居中故障窗口。
//! - 独立紧凑故障弹窗（`"fault-alert"`）：
//!   - `skip_taskbar(true)`、`always_on_top(false)`（不做常驻置顶）；
//!   - 按星回主窗口所在显示器的可用工作区（`MONITORINFO.rcWork`）居中，考虑多屏、窗口偏置、DPI 缩放与最小化；
//!   - 主窗口在后台/最小化/托盘时也能以 `SW_SHOWNOACTIVATE` + `HWND_TOP` 浮现，不强夺键盘焦点，防止回车误触启动；
//!   - 点击任务栏星回图标或托盘唤起主窗口时，若仍有未读故障，自动将故障窗口抬至主窗口上方。

use std::sync::Mutex;
use tauri::{
    image::Image,
    window::{ProgressBarState, ProgressBarStatus},
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

use crate::commands::bug_report::{ActiveRunRecord, BugReportSnapshot};

pub const FAULT_ALERT_WINDOW_LABEL: &str = "fault-alert";
pub const FAULT_ALERT_LOGICAL_WIDTH: f64 = 468.0;
pub const FAULT_ALERT_COLLAPSED_HEIGHT: f64 = 308.0;
pub const FAULT_ALERT_EXPANDED_HEIGHT: f64 = 524.0;

const TRAY_TOOLTIP_DEFAULT: &str = "星回 Asterloop";
const TRAY_TOOLTIP_UNREAD_FAULT: &str = "星回 Asterloop · 有未读故障，点击查看";

static LAST_SHOWN_SIGNATURE: Mutex<Option<String>> = Mutex::new(None);
static LAST_EXPANDED_STATE: Mutex<bool> = Mutex::new(false);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskbarVisualState {
    ErrorUnread {
        progress: u64,
        overlay: bool,
        tray_tooltip: &'static str,
    },
    Running {
        progress: Option<u64>,
        tray_tooltip: &'static str,
    },
    Idle {
        tray_tooltip: &'static str,
    },
}

/// 纯状态机：计算主窗口任务栏与托盘应呈现的状态。
/// 核心不变量：只要 `unread_count > 0`，永远保持 `ErrorUnread`，不会被任务结束回调抹掉。
pub fn compute_taskbar_visual_state(
    unread_count: usize,
    active_run: Option<&ActiveRunRecord>,
) -> TaskbarVisualState {
    if unread_count > 0 {
        return TaskbarVisualState::ErrorUnread {
            progress: 100,
            overlay: true,
            tray_tooltip: TRAY_TOOLTIP_UNREAD_FAULT,
        };
    }
    if let Some(run) = active_run {
        let progress = run.target_battles.and_then(|target| {
            if target == 0 {
                return None;
            }
            let pct = ((run.completed_battles.min(target) as u64) * 100) / (target as u64);
            Some(pct.clamp(1, 100))
        });
        return TaskbarVisualState::Running {
            progress,
            tray_tooltip: TRAY_TOOLTIP_DEFAULT,
        };
    }
    TaskbarVisualState::Idle {
        tray_tooltip: TRAY_TOOLTIP_DEFAULT,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// 纯几何计算：在指定显示器可用工作区内居中并严格钳制边界。
pub fn compute_centered_work_area_rect(
    work_x: i32,
    work_y: i32,
    work_w: i32,
    work_h: i32,
    desired_w: i32,
    desired_h: i32,
) -> PhysicalRect {
    let safe_work_w = work_w.max(320);
    let safe_work_h = work_h.max(240);
    let margin_x = if safe_work_w > 400 { 24 } else { 0 };
    let margin_y = if safe_work_h > 300 { 24 } else { 0 };
    let max_w = (safe_work_w - margin_x).max(320);
    let max_h = (safe_work_h - margin_y).max(240);

    let w = desired_w.clamp(320, max_w);
    let h = desired_h.clamp(220, max_h);

    let raw_x = work_x + (safe_work_w - w) / 2;
    let raw_y = work_y + (safe_work_h - h) / 2;

    let min_x = work_x;
    let max_x = work_x + (safe_work_w - w).max(0);
    let min_y = work_y;
    let max_y = work_y + (safe_work_h - h).max(0);

    PhysicalRect {
        x: raw_x.clamp(min_x, max_x),
        y: raw_y.clamp(min_y, max_y),
        width: w as u32,
        height: h as u32,
    }
}

/// 构造 32×32 RGBA 红色感叹号任务栏角标（高对比度白环 + 红底 + 白色感叹号）
pub fn build_red_alert_overlay_icon() -> Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    let cx = 15.5_f32;
    let cy = 15.5_f32;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * SIZE + x) * 4) as usize;
            if dist <= 13.0 {
                // 红色实心圆 (#DC2626)
                rgba[idx] = 220;
                rgba[idx + 1] = 38;
                rgba[idx + 2] = 38;
                rgba[idx + 3] = 255;
            } else if dist <= 15.2 {
                // 白色外描边，保证深浅任务栏均清晰可见
                rgba[idx] = 255;
                rgba[idx + 1] = 255;
                rgba[idx + 2] = 255;
                rgba[idx + 3] = 245;
            }
        }
    }
    // 白色感叹号竖杠 (x: 14..18, y: 7..19)
    for y in 7..=18 {
        for x in 14..=17 {
            let idx = ((y * SIZE + x) * 4) as usize;
            rgba[idx] = 255;
            rgba[idx + 1] = 255;
            rgba[idx + 2] = 255;
            rgba[idx + 3] = 255;
        }
    }
    // 白色感叹号圆点 (x: 14..18, y: 21..25)
    for y in 21..=24 {
        for x in 14..=17 {
            let idx = ((y * SIZE + x) * 4) as usize;
            rgba[idx] = 255;
            rgba[idx + 1] = 255;
            rgba[idx + 2] = 255;
            rgba[idx + 3] = 255;
        }
    }
    Image::new_owned(rgba, SIZE, SIZE)
}

fn unread_signature(snap: &BugReportSnapshot) -> Option<String> {
    let newest = snap.incidents.iter().find(|i| i.unread)?;
    Some(format!(
        "{}#{}#{}#{}",
        newest.event_id,
        newest.occurrence_count,
        newest.recovered_at.as_deref().unwrap_or(""),
        snap.unread_count
    ))
}

#[cfg(windows)]
fn resolve_main_monitor_work_area(app: &AppHandle) -> Option<(i32, i32, i32, i32, f64)> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromRect, MonitorFromWindow, MONITORINFO,
        MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowPlacement, IsIconic, IsWindowVisible, WINDOWPLACEMENT,
    };

    let main = app.get_webview_window("main")?;
    let scale = main.scale_factor().unwrap_or(1.0);
    let raw_hwnd = main.hwnd().ok()?;
    let hwnd = HWND(raw_hwnd.0);

    unsafe {
        let hmon = if IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            let mut wp = WINDOWPLACEMENT {
                length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            if GetWindowPlacement(hwnd, &mut wp).is_ok() {
                MonitorFromRect(&wp.rcNormalPosition, MONITOR_DEFAULTTONEAREST)
            } else {
                MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY)
            }
        } else {
            MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
        };

        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(hmon, &mut info).as_bool() {
            let r = info.rcWork;
            return Some((r.left, r.top, r.right - r.left, r.bottom - r.top, scale));
        }
    }
    None
}

#[cfg(not(windows))]
fn resolve_main_monitor_work_area(app: &AppHandle) -> Option<(i32, i32, i32, i32, f64)> {
    let main = app.get_webview_window("main")?;
    let monitor = main
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let wa = monitor.work_area();
    Some((
        wa.position.x,
        wa.position.y,
        wa.size.width as i32,
        wa.size.height as i32,
        scale,
    ))
}

#[cfg(windows)]
fn show_window_no_activate_top(window: &tauri::WebviewWindow, rect: PhysicalRect) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
    };

    if let Ok(raw) = window.hwnd() {
        let hwnd = HWND(raw.0);
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                rect.x,
                rect.y,
                rect.width as i32,
                rect.height as i32,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    } else {
        let _ = window.set_size(PhysicalSize::new(rect.width, rect.height));
        let _ = window.set_position(PhysicalPosition::new(rect.x, rect.y));
        let _ = window.show();
    }
}

#[cfg(not(windows))]
fn show_window_no_activate_top(window: &tauri::WebviewWindow, rect: PhysicalRect) {
    let _ = window.set_size(PhysicalSize::new(rect.width, rect.height));
    let _ = window.set_position(PhysicalPosition::new(rect.x, rect.y));
    let _ = window.show();
}

#[cfg(windows)]
fn flash_main_taskbar_briefly_if_background(main: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        FlashWindowEx, GetForegroundWindow, FLASHWINFO, FLASHW_TRAY,
    };

    if let Ok(raw) = main.hwnd() {
        let hwnd = HWND(raw.0);
        unsafe {
            if GetForegroundWindow() == hwnd {
                return;
            }
            let info = FLASHWINFO {
                cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
                hwnd,
                dwFlags: FLASHW_TRAY,
                uCount: 3,
                dwTimeout: 0,
            };
            let _ = FlashWindowEx(&info);
        }
    }
}

fn set_fault_fallback(app: &AppHandle, enabled: bool) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(&format!(
            "document.documentElement.dataset.faultFallback='{enabled}';window.dispatchEvent(new Event('asterloop-fault-fallback'));"
        ));
        if enabled {
            let _ = main.show();
            let _ = main.unminimize();
        }
    }
}

fn position_and_show_fault_window(app: &AppHandle, expanded: bool) {
    let (work_x, work_y, work_w, work_h, scale) = resolve_main_monitor_work_area(app)
        .unwrap_or((0, 0, 1920, 1040, 1.0));
    let logical_h = if expanded {
        FAULT_ALERT_EXPANDED_HEIGHT
    } else {
        FAULT_ALERT_COLLAPSED_HEIGHT
    };
    let desired_w = (FAULT_ALERT_LOGICAL_WIDTH * scale).round() as i32;
    let desired_h = (logical_h * scale).round() as i32;
    let rect = compute_centered_work_area_rect(work_x, work_y, work_w, work_h, desired_w, desired_h);

    if let Some(existing) = app.get_webview_window(FAULT_ALERT_WINDOW_LABEL) {
        let _ = existing.set_always_on_top(false);
        let _ = existing.set_skip_taskbar(true);
        set_fault_fallback(app, false);
        show_window_no_activate_top(&existing, rect);
        return;
    }

    let builder = WebviewWindowBuilder::new(
        app,
        FAULT_ALERT_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=fault-alert".into()),
    )
    .title("星回 Asterloop · 故障提醒")
    .inner_size(FAULT_ALERT_LOGICAL_WIDTH, logical_h)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .decorations(false)
    .shadow(true)
    .skip_taskbar(true)
    .always_on_top(false)
    .focused(false)
    .visible(false);

    match builder.build() {
        Ok(win) => {
            set_fault_fallback(app, false);
            show_window_no_activate_top(&win, rect);
        }
        Err(err) => {
            set_fault_fallback(app, true);
            log::warn!("[taskbar_alert] 创建独立故障弹窗失败（主窗口将兜底显示）: {err}");
        }
    }
}

fn apply_taskbar_visual(app: &AppHandle, visual: &TaskbarVisualState, should_flash: bool) {
    if let Some(main) = app.get_webview_window("main") {
        match visual {
            TaskbarVisualState::ErrorUnread {
                progress,
                overlay,
                ..
            } => {
                let _ = main.set_progress_bar(ProgressBarState {
                    status: Some(ProgressBarStatus::Error),
                    progress: Some(*progress),
                });
                #[cfg(windows)]
                if *overlay {
                    let _ = main.set_overlay_icon(Some(build_red_alert_overlay_icon()));
                }
                #[cfg(not(windows))]
                let _ = overlay;
                #[cfg(windows)]
                if should_flash {
                    flash_main_taskbar_briefly_if_background(&main);
                }
                #[cfg(not(windows))]
                let _ = should_flash;
            }
            TaskbarVisualState::Running { progress, .. } => {
                #[cfg(windows)]
                let _ = main.set_overlay_icon(None);
                match progress {
                    Some(p) => {
                        let _ = main.set_progress_bar(ProgressBarState {
                            status: Some(ProgressBarStatus::Normal),
                            progress: Some(*p),
                        });
                    }
                    None => {
                        let _ = main.set_progress_bar(ProgressBarState {
                            status: Some(ProgressBarStatus::None),
                            progress: None,
                        });
                    }
                }
            }
            TaskbarVisualState::Idle { .. } => {
                #[cfg(windows)]
                let _ = main.set_overlay_icon(None);
                let _ = main.set_progress_bar(ProgressBarState {
                    status: Some(ProgressBarStatus::None),
                    progress: None,
                });
            }
        }
    }

    let tooltip = match visual {
        TaskbarVisualState::ErrorUnread { tray_tooltip, .. }
        | TaskbarVisualState::Running { tray_tooltip, .. }
        | TaskbarVisualState::Idle { tray_tooltip } => tray_tooltip,
    };
    let _ = crate::tray::update_tray_tooltip(tooltip);
}

/// 根据最新故障快照同步任务栏红条/角标、托盘提示以及独立居中故障弹窗。
pub fn sync_from_bug_snapshot(app: &AppHandle, snap: &BugReportSnapshot, force_present: bool) {
    let visual = compute_taskbar_visual_state(snap.unread_count, snap.active_run.as_ref());
    let next_sig = unread_signature(snap);
    let is_new_or_changed = {
        let mut guard = LAST_SHOWN_SIGNATURE.lock().unwrap_or_else(|e| e.into_inner());
        let changed = *guard != next_sig;
        *guard = next_sig.clone();
        changed
    };

    let app_clone = app.clone();
    let visual_clone = visual.clone();
    let has_unread = snap.unread_count > 0;
    let should_present = has_unread && (is_new_or_changed || force_present);
    let should_flash = has_unread && is_new_or_changed;

    let _ = app.run_on_main_thread(move || {
        apply_taskbar_visual(&app_clone, &visual_clone, should_flash);
        if should_present {
            let expanded = *LAST_EXPANDED_STATE.lock().unwrap_or_else(|e| e.into_inner());
            position_and_show_fault_window(&app_clone, expanded);
        } else if !has_unread {
            *LAST_EXPANDED_STATE.lock().unwrap_or_else(|e| e.into_inner()) = false;
            if let Some(win) = app_clone.get_webview_window(FAULT_ALERT_WINDOW_LABEL) {
                let _ = win.hide();
            }
        }
    });
}

/// 点击任务栏星回图标 / 主窗口获得焦点 / 托盘还原主窗口时调用：
/// 重申任务栏红条状态（兼容启动早期 TaskbarButtonCreated 尚未完成的情况）并将未读故障窗抬到前端。
pub fn on_main_window_activated(app: &AppHandle) {
    let snap = crate::commands::bug_report::get_state_impl();
    if snap.unread_count == 0 {
        return;
    }
    let visual = compute_taskbar_visual_state(snap.unread_count, snap.active_run.as_ref());
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_taskbar_visual(&app_clone, &visual, false);
        let expanded = *LAST_EXPANDED_STATE.lock().unwrap_or_else(|e| e.into_inner());
        position_and_show_fault_window(&app_clone, expanded);
    });
}

/// 展开/折叠「技术详情」时动态调整独立故障弹窗高度并保持在工作区居中钳制。
pub fn resize_fault_alert_window(app: &AppHandle, expanded: bool) {
    *LAST_EXPANDED_STATE.lock().unwrap_or_else(|e| e.into_inner()) = expanded;
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if app_clone.get_webview_window(FAULT_ALERT_WINDOW_LABEL).is_some() {
            position_and_show_fault_window(&app_clone, expanded);
        }
    });
}

/// 主窗口真正关闭退出时一并销毁独立故障弹窗，避免残留隐藏窗口阻断进程退出。
pub fn close_fault_window(app: &AppHandle) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window(FAULT_ALERT_WINDOW_LABEL) {
            let _ = win.close();
        }
    });
}

#[tauri::command]
pub fn bug_report_resize_alert_window(app: AppHandle, expanded: bool) {
    resize_fault_alert_window(&app, expanded);
}

#[tauri::command]
pub fn bug_report_sync_alert_ui(app: AppHandle) {
    let snap = crate::commands::bug_report::get_state_impl();
    sync_from_bug_snapshot(&app, &snap, snap.unread_count > 0);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::bug_report::ActiveRunRecord;

    fn sample_active_run(completed: u32, target: Option<u32>) -> ActiveRunRecord {
        ActiveRunRecord {
            run_id: "RUN-1".to_string(),
            instance_id: "inst-1".to_string(),
            pid: 1,
            app_version: "1.3.0".to_string(),
            root_task_id: Some(100),
            task_name: "终章".to_string(),
            task_mode: "finale".to_string(),
            target_battles: target,
            completed_battles: completed,
            sanitized_settings: "入口=终章".to_string(),
            started_at: "2026-12-26T13:30:00+08:00".to_string(),
            last_heartbeat_at: "2026-12-26T13:35:00+08:00".to_string(),
            last_progress_at: "2026-12-26T13:35:00+08:00".to_string(),
            last_success_node: None,
            waiting_node: None,
            waiting_for_support: false,
            retries: 0,
            capture_status: "未知".to_string(),
            manual_stop_requested: false,
            bond_goal_stopped: false,
            active_stall_event_id: None,
            trail: vec![],
            original_failed_node: None,
            original_failure_stage: None,
            original_failure_reason: None,
            confirmed_stage: None,
            stage_timings: vec![],
            same_node_streak: 0,
            last_node_seen: None,
            last_recognition_mono: None,
            started_mono: None,
            last_heartbeat_mono: None,
            last_progress_mono: None,
            last_distinct_progress_mono: None,
            last_flushed_mono: None,
            current_stage_started_mono: None,
            current_stage_name: None,
            current_stage_node: None,
            dirty: false,
        }
    }

    #[test]
    fn unread_error_overrides_idle_and_running_progress() {
        // 即使任务已结束（active_run=None），只要存在未读故障，任务栏必须保持红色 Error 状态与 100% 可见进度
        let s1 = compute_taskbar_visual_state(1, None);
        assert_eq!(
            s1,
            TaskbarVisualState::ErrorUnread {
                progress: 100,
                overlay: true,
                tray_tooltip: TRAY_TOOLTIP_UNREAD_FAULT,
            }
        );

        // 任务仍在运行且存在未读故障（如疑似停滞）时，也保持红色提醒
        let run = sample_active_run(2, Some(10));
        let s2 = compute_taskbar_visual_state(1, Some(&run));
        assert!(matches!(s2, TaskbarVisualState::ErrorUnread { progress: 100, .. }));

        // 用户确认已读后，若仍在运行则立即恢复实际进度；若已空闲则清除红条
        let s3 = compute_taskbar_visual_state(0, Some(&run));
        assert_eq!(
            s3,
            TaskbarVisualState::Running {
                progress: Some(20),
                tray_tooltip: TRAY_TOOLTIP_DEFAULT,
            }
        );
        let s4 = compute_taskbar_visual_state(0, None);
        assert_eq!(
            s4,
            TaskbarVisualState::Idle {
                tray_tooltip: TRAY_TOOLTIP_DEFAULT,
            }
        );
    }

    #[test]
    fn work_area_centering_handles_multi_monitor_negative_offsets_and_small_screens() {
        // 左侧副屏（负坐标）1920x1040 工作区，150% DPI 下的 702x462 物理弹窗
        let r1 = compute_centered_work_area_rect(-1920, 0, 1920, 1040, 702, 462);
        assert_eq!(r1.x, -1920 + (1920 - 702) / 2);
        assert_eq!(r1.y, (1040 - 462) / 2);
        assert_eq!(r1.width, 702);
        assert_eq!(r1.height, 462);

        // 右侧副屏高分缩放 + 小高度工作区：严格钳制在工作区内不越界
        let r2 = compute_centered_work_area_rect(2560, 40, 1280, 680, 900, 900);
        assert!(r2.x >= 2560);
        assert!(r2.y >= 40);
        assert!(r2.x + r2.width as i32 <= 2560 + 1280);
        assert!(r2.y + r2.height as i32 <= 40 + 680);
    }

    #[test]
    fn red_alert_overlay_icon_is_valid_32x32_rgba() {
        let icon = build_red_alert_overlay_icon();
        assert_eq!(icon.width(), 32);
        assert_eq!(icon.height(), 32);
        assert_eq!(icon.rgba().len(), 32 * 32 * 4);
    }
}
