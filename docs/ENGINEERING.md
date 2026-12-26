# 星回 Asterloop 工程手册（ENGINEERING.md）

> 适用范围：供后续实机缺陷排查、局部功能修正与纯视觉/主题优化的新会话或维护者快速定位代码入口与工程边界。
>
> - **当前代码基线**：`Asterloop` 仓库 `main` 分支（正式发布标签 `v1.3.0`，在前序 `v1.3.0-rc.1` / `1219a07` 基础上完成独立居中故障弹窗与 Windows 任务栏红标、满仓回主界面安全恢复、羁绊换人性能优化与分段诊断）
> - **上游业务基线**：`MaaFgo v2.0.66`（严禁自动跟随上游覆盖程序或资源，通知铃铛内保持只读）
> - **桌面壳基线**：Tauri v2（Rust）+ React 19 + TypeScript + Vite 7 + Zustand（单实例个人工作台模式）

---

## 一、仓库真实目录与关键代码入口

| 目录 / 文件 | 职责 | 关键函数 / 入口 |
| :--- | :--- | :--- |
| `src/App.tsx` | 顶层壳布局、按需设备连接浮层、居中故障回退浮层、全局快捷键与托盘监听 | `App`、`utilityPanel`、`FaultAlertOverlay`、`mxu-start-tasks` / `mxu-stop-tasks` |
| `src/components/TabBar.tsx` | 左侧固定三入口（重复刷取 / 无限池 / 友情与搓丸子）+ 动态已加功能 + 更多 + 底部连接入口 + 均分三工具（铃铛 / 明暗 / 设置，已移除左下角日志入口） | `TabBar`、`nav-update-btn`、`nav-connection-btn` |
| `src/components/maafgo/FarmingPage.tsx` | 首页「重复刷取」与「柱子战（终章）」主界面、统一「羁绊达成处理」、备选换上场队列 | `FarmingPage`、`handleSelectTenPlusAction`、`handleSelectNineAction`、`syncLegacyBondSwitches` |
| `src/components/maafgo/FarmingConfirmModal.tsx` | 启动前独立确认弹窗（普通周回与柱子战共用，含 5★/梦火二次提醒） | `FarmingConfirmModal`、`handleConfirmAndRun` |
| `src/components/maafgo/BondRotationControls.tsx` | 羁绊触发条件与方形头像备选队列（`46px` 单行 4 头像 + 末尾不可拖拽 `＋`） | `BondCandidateAvatarGrid`、`BondTriggerSelector` |
| `src/components/maafgo/LotteryPage.tsx` | 无限池抽奖 / 整理礼物盒 / 变还种火三段流程页 | `LotteryPage`、`setStageSwitch` |
| `src/components/maafgo/FpCePage.tsx` | 免费友情 10 连 / 搓丸子 / 自动喂从者（选人与等级校验） | `FpCePage`、`validateFeedTargetLevel` |
| `src/components/maafgo/MorePage.tsx` & `CustomFeaturePage.tsx` | 「更多」功能库、固定到左侧栏、「终章」统一跳转柱子战、幕间与强化前置导航 | `MorePage`、`CustomFeaturePage`、`buildCustomFeatureRunPlan` |
| `src/components/Toolbar.tsx` | 全局任务启停中枢（按钮 / F10 / F11 / 托盘 / 定时）、出站安全净化、重复启动防抖 | `runStartTasksForInstance`、`handleStartTasks`、`stopTasksForInstance` |
| `src/components/FaultAlertDialog.tsx` & `src/utils/faultPresentation.ts` | 独立紧凑居中故障弹窗（Tauri 独立窗 `/?window=fault-alert` + 浏览器回退 `z-[200]`）、自然中文首屏、折叠技术详情、「导出本次故障」「知道了」 | `FaultAlertCard`、`FaultAlertWindow`、`FaultAlertOverlay`、`buildFaultFirstScreenCopy` |
| `src/components/settings/DebugSection.tsx` | 设置页调试区轻量「导出最近故障」操作（不新增日志页面） | `DebugSection`、`settings-export-latest-bug-btn` |
| `src/services/maafgoFarmingService.ts` | 刷取与柱子战状态读取、校验、提交计划生成、编队方案读写与「打开截图文件夹」 | `readFarmingState`、`validateFarmingState`、`buildFarmingSubmissionPlan`、`openScreencapDir` |
| `src/services/bugReportService.ts` | 故障诊断前后端同步、未读计数订阅、单次中文提醒与写入失败警告 | `subscribeBugReportState`、`markBugIncidentRead`、`exportBugIncident` |
| `src/services/asterloopUpdateService.ts` | 星回自身 GitHub Release 更新检查与退出更新触发（独立于 MaaFgo 只读公告） | `checkAsterloopUpdate`、`requestAsterloopRelaunchUpdate` |
| `src/utils/supportSearchPolicy.ts` | 个人模式安全净化、统一羁绊策略解析、出站 `pipeline_override` 深合并与拦截校验 | `sanitizeTaskForPersonalMode`、`resolveUnifiedBondPolicy`、`applyPersonalModePipelineGuards`、`validatePersonalModeTaskSafety` |
| `src/utils/farmingProgressTracker.ts` | 底栏完成场数追踪（消费执行端权威进度回调，免疫子 `task_id` 失配） | `beginFarmingProgressRun`、`applyFarmingProgressCallback` |
| `src/stores/helpers.ts` | 选项持久化清洗与本地扩展键白名单（保护 6 个星回扩展选项跨重载不丢失） | `sanitizeOptionValue`、`LOCAL_EXTENSION_*` |
| `src-tauri/src/commands/maa_core.rs` | MaaFramework `Tasker` 生命周期、提交任务、停止任务、Sink 回调分发 | `run_task_impl`、`stop_task_impl`、`handle_task_callback` |
| `src-tauri/src/commands/bug_report.rs` | 独立故障日志 `Asterloop-bug.log` 写入与轮换、崩溃恢复、满仓/羁绊分段耗时、原始失败节点保留、诚实取帧状态、疑似停滞与原地打转监测、隐私脱敏与导出 | `init_on_startup`、`on_task_posted`、`on_maa_event`、`on_manual_stop_requested`、`export_incident_impl` |
| `src-tauri/src/taskbar_alert.rs` | Windows 任务栏红色故障提醒（`TBPF_ERROR` + 100% 进度 + 32×32 红感叹号角标 + 后台短暂闪烁 + 纯托盘提示）与显示器工作区居中独立故障窗口 | `sync_from_bug_snapshot`、`on_main_window_activated`、`compute_taskbar_visual_state`、`compute_centered_work_area_rect` |
| `src-tauri/src/commands/asterloop_update.rs` & `src-tauri/scripts/apply_asterloop_update.ps1` | Ed25519 Manifest 验签、同步区外暂存与 Windows 退出更新脚本（`include_str!` 嵌入） | `check_asterloop_update`、`spawn_windows_exit_updater` |
| `src-tauri/src/commands/system.rs` | 系统命令、`open_screencap_dir`（自动创建并打开 `debug/screencap/`） | `open_screencap_dir` |
| `src-tauri/src/web_server.rs` | 本地 HTTP/WS 服务（`127.0.0.1:12701`，同时服务桌面 WebUI 调试与浏览器预览） | `start_web_server`、`/api/bug-report/*`、`/api/asterloop-update/*` |
| `agent-patches/agent/...` | 覆盖到上游 MaaFgo `v2.0.66` Agent 之上的星回定制 Python 补丁 | `finale_inventory.py`、`auto_battle_repeat_action.py`、`bond_stop_action.py`、`bond_flame.py`、`bond_priority.py`、`bond_rotation_action.py`、`mxu_bond_rotation.py`、`runtime.py`、`executor.py` |

---

## 二、发行包合成机制（上游 MaaFgo + 本地补丁）

Windows x64 便携版由 `.github/workflows/build-windows.yml` 在 GitHub Actions（`windows-latest`）自动合成：

1. **前端与桌面端编译**：`pnpm build` 生成 `dist/`，再经 `cargo build --release` 编译为 `Asterloop.exe`（前端资源编译期静态内嵌）。
2. **拉取锁定上游**：下载官方 `MaaFgo v2.0.66` Windows x64 运行包（含 `resource/`、`tasks/`、`options/`、`i18n/`、`python/`、`maafw/`、`agent/`、`web/`、`interface.json`），移除旧 `MaaFgo.exe` / `MXU.exe`。
3. **叠加本地补丁**：将 `Asterloop.exe`、`Asterloop.ico`、`NOTICE.md`、`README.md` 放入根目录，并将 `agent-patches/agent/**` 覆盖到运行包 `agent/` 对应路径，随后对所有补丁 `.py` 文件执行内置 Python `py_compile` 语法核验。
4. **干净打包与签名（在烟雾测试前）**：打包为 `Asterloop-v<ver>-win-x86_64-portable.zip`（顶层含单层 `Asterloop/`，自更新与平铺脚本会自动剥离该层），生成 `SHA256SUMS.txt` 与 `asterloop-release-manifest.json`，使用 Actions Secret `ASTERLOOP_SIGNING_PRIVATE_KEY` 进行 Ed25519 签名（公钥硬编码在 `asterloop_update.rs`）。
5. **隔离烟雾与真实退出脚本测试**：解压到独立目录运行 `windows_smoke_check.ps1`，随后直接运行生产脚本 `src-tauri/scripts/apply_asterloop_update.ps1` 验证 3 种故障场景（提交后拉起失败保留新文件、SHA 失配完整回滚、旧进程超时未退出安全中止）。

---

## 三、设置 → 桌面端 → 执行层 → 进度回传链路

1. **前端配置与持久化**：用户在界面修改选项 → `useAppStore.setTaskOptionValue` → `configService` 原子落盘至 `config/mxu-MaaFgo.json`（其中 6 个星回扩展键由 `src/stores/helpers.ts` 白名单保护，重启/重载不丢失）。
2. **启动确认与出站保护**：
   - `FarmingConfirmModal`（及 `Toolbar.tsx` 快捷键/托盘）调用 `buildFarmingSubmissionPlan` → `sanitizeTaskForPersonalMode`（按场景剔除非刷取任务的茶壶、阻断圣晶石与未确认 5★、拦截柱子战强化）。
   - `generateTaskPipelineOverride` 展开 `interface.json` + `options/*.json` 为覆盖层数组 → `applyPersonalModePipelineGuards` 深合并 `attach`（注入禁用圣晶石/助战兜底 + 统一羁绊策略，保留 `battle_count` / `finale_inventory_check`）→ `validatePersonalModeTaskSafety` 最终复核后才允许调用 `maa_run_task`。
3. **桌面后端执行与故障记账**：
   - `maa_core.rs::run_task_impl` 将任务交给 `MaaFramework Tasker`，同时调用 `bug_report::on_task_posted` 立即落盘 `activeRun`。
   - 运行期间 `Tasker` Sink 与 `Context` Sink 的全部节点/动作事件流经 `telemetry.rs`、`focus.rs`、`bug_report::on_maa_event` 并转发给前端。
   - 点击停止调用 `stop_task_impl` 前先置位 `bug_report::on_manual_stop_requested`，确保主动停止不产生误报。
4. **权威胜场进度回传**：
   - `auto_battle_repeat_action.py` 每场确认胜利（非战败/撤退/进本前满仓重试；含胜场羁绊停止）立即通过 `context.run_task("星回-周回场次进度", ...)` 发送 `focus.asterloop_farming_progress`（携带外层 `root_task_id`、`battle`、`completed`、`target`、`reason`）。
   - 前端 `farmingProgressTracker.ts` 按 `root_task_id === activeTaskId` 消费并去重更新底栏，同时后端 `bug_report.rs` 同步更新 `completedBattles`，彻底解决 `Context::run_task` 子 `task_id` 变化导致的 `0 / N` 卡死问题。

---

## 四、满仓变还续刷流程图（柱子战 / 终章）

```mermaid
flowchart TD
    A["首页「重复刷取 → 柱子战」/「更多 → 终章」"] --> B["FarmingConfirmModal 核对点位/副本顺序/卖种火星级"]
    B --> C["Toolbar 出站保护 + 校验通过 → maa_run_task(终章)"]
    C --> D["通用战斗调度 → 执行章节导航 → 原生自动战斗_多次入口"]
    D --> E["第 k 场战斗：执行进本 → 原生自动战斗入口 → 结算"]
    E --> F{"是否弹出「从者数已超上限」?"}
    F -- "否" --> G["确认胜利 → 上报 focus.asterloop_farming_progress (k/N)"]
    G --> H{"k < N?"}
    H -- "是" --> E
    H -- "否" --> Z["正常完成 (不报错、清除 activeRun)"]
    F -- "是" --> I["终章-关闭从者仓满 → 终章-仓满交接 (HANDOFF=1)"]
    I --> J{"已进入结算 (settled)?"}
    J -- "是 (战后满仓)" --> K["success_count += 1 并上报进度; retry_entry=False"]
    J -- "否 (进本前满仓)" --> L["不加场; retry_entry=True"]
    K --> M{"是否末场且非重试?"}
    M -- "是" --> Z
    M -- "否" --> N["finale_inventory.recover(): 回主界面 → 变还 1 批勾选种火"]
    L --> N
    N --> O["地图导航 → 终章-核对地点 → 优先「终章-重进上次执行」, 否则按副本顺序选关"]
    O --> P{"命中「终章-助战确认」?"}
    P -- "否 / 仍满仓" --> Q["安全中止 → 写入 Asterloop-bug.log + 红感叹号提醒"]
    P -- "是" --> R["sessions.invalidate 清理残留连续出击态; 标记 resumed=True"]
    R --> S["下一轮直入「进本流程」(跳过点击关卡) → 助战筛选(不降级) → 队伍确认/原方案核对 → 开战"]
    S --> E
```

---

## 五、文件与目录路径总表

| 数据类型 | Windows 实际路径 | macOS 开发/预览路径 | 说明与保留规则 |
| :--- | :--- | :--- | :--- |
| 程序平铺目录 | `<Syncthing>\MaaFgo\Asterloop.exe` | `/Users/linzifeng/Documents/Syncthing/MaaFgo/`（同步源） | **严禁嵌套 `Asterloop/` 子目录**；更新/替换不触碰下方用户数据 |
| 个人主配置 | `<程序目录>\config\mxu-MaaFgo.json` | 同左（预览隔离时在 `~/Library/Application Support/MXU/config/`） | 保存任务参数、6 个星回扩展键与界面设置 |
| 本地编队方案 | `<程序目录>\config\Battle\*.json` | 同左 | 编辑器读写与校验哈希来源；更新/回滚必须保留 |
| 羁绊纪念截图 | `<程序目录>\debug\screencap\` | 同左 | 10–15 级新达成自动留图，前端「打开截图文件夹」直达（被 `.stignore` 排除同步） |
| 普通运行日志 | `<程序目录>\debug\` / `logs\` | 同左 | 普通流水日志，允许用户清空或随调试清理 |
| **独立故障日志** | **`%LOCALAPPDATA%\Asterloop\diagnostics\Asterloop-bug.log`** | **`~/Library/Application Support/Asterloop/diagnostics/Asterloop-bug.log`** | **UTF-8 纯文本持续追加**；单文件 `2 MiB` 轮换、最多保留 3 份归档（总占用 `<= 8 MiB`）；独立于程序替换与 Syncthing；清空普通日志/清缓存/升级**绝不删除**；支持环境变量 `ASTERLOOP_DIAGNOSTICS_DIR` 隔离测试 |
| 故障状态索引 | `%LOCALAPPDATA%\Asterloop\diagnostics\bug-state.json` | 同上目录 `bug-state.json` | 持久化 `activeRun`（崩溃恢复依据）、最近 60 条故障未读/合并状态与已补记 `runId` 防重集合 |
| 单次故障导出 | `%LOCALAPPDATA%\Asterloop\diagnostics\exports\Asterloop-bug-<eventId>.txt` | 同上目录 `exports/` | 点击「导出本次故障」生成的独立脱敏文本，默认本地保存，禁止自动上传 |
| 自更新暂存区 | `%LOCALAPPDATA%\Asterloop\updates\` | `~/Library/Application Support/Asterloop/updates/` | 位于 Syncthing 同步目录外，避免同步冲突 |

---

## 六、构建、验证、平铺部署与回退命令

### 1. 本地验证（修改代码后按受影响范围运行）
```bash
# 前端类型检查、单测与生产构建
npx tsc --noEmit
npx tsx --test tests/round5FinaleNavGameData.test.ts
npx tsx --test tests/v130BondCounterUpdater.test.ts
npx tsx --test tests/v130FaultAlertAndPolicy.test.ts
npm run build

# Rust 核心单测（自更新 + 独立故障诊断 + Windows 任务栏提醒）
cargo test --manifest-path src-tauri/Cargo.toml --lib asterloop_update
cargo test --manifest-path src-tauri/Cargo.toml --lib bug_report
cargo test --manifest-path src-tauri/Cargo.toml --lib taskbar_alert

# Python 离线回放（终章满仓 3 场闭环 + 6 场景 + 回主界面与羁绊换人回归；需指向 v2.0.66 运行包）
MAAFGO_RUNTIME_DIR=/Users/linzifeng/Documents/Syncthing/MaaFgo \
  /Users/linzifeng/Documents/MaaFgo-dev/.venv/bin/python3 tests/test_finale_fullbox_resume_replay.py
MAAFGO_RUNTIME_DIR=/Users/linzifeng/Documents/Syncthing/MaaFgo \
  /Users/linzifeng/Documents/MaaFgo-dev/.venv/bin/python3 tests/test_v130_return_home_and_bond_rotation.py
```

### 2. Windows CI 打包与发布
- 推送 `main` 自动触发 `.github/workflows/build-windows.yml`（需仓库 Secrets 配置 `ASTERLOOP_SIGNING_PRIVATE_KEY`）。
- 核对 CI 产物 `Asterloop-v<ver>-win-x86_64-portable.zip` 的 SHA-256 与 `asterloop-release-manifest.json.sig` Ed25519 验签通过后，再通过 `gh release create` 发布新标签（保留旧 Release）。

### 3. 平铺部署、外部备份与回退
- **部署前必做外部备份**：先将整个 `/Users/linzifeng/Documents/Syncthing/MaaFgo/` 复制到 Syncthing 目录之外（例如 `/Users/linzifeng/Documents/MaaFgo-backup-<YYYYMMDD>-pre-<ver>/`）。
- **平铺替换规则**：用 Python `zipfile`（避免 macOS `/usr/bin/unzip` 中文文件名异常）解压 ZIP 到临时目录，剥离顶层 `Asterloop/` 后，仅覆盖运行文件，**严格跳过** `config/`、`debug/`、`logs/`、`cache/`、`history/`、`.stfolder`、`.stignore`、`.stversions`。核对最终可执行路径为 `.../MaaFgo/Asterloop.exe` 且 SHA-256 匹配 Manifest。
- **快速回退**：退出 Windows 端程序，将外部备份中的运行文件（或整个目录，保留最新 `config/`）拷回 Syncthing 目录并核对 `Asterloop.exe` 哈希即可。

---

## 七、后续视觉优化边界（可改 vs 必须保持稳定）

### 可安全修改的纯视觉 / 布局层
- 样式表与主题变量：`src/styles/maafgo-shell.css`、`src/index.css`、`src/themes/`（颜色、字体、圆角、阴影、间距、卡片边框）。
- 壳层与页面展示排版：`src/components/maafgo/FeaturePageShell.tsx`、`TeamPreviewStrip.tsx`、`FarmingPage.tsx`（视觉布局/分组样式）、`LotteryPage.tsx`、`FpCePage.tsx`、`MorePage.tsx`、`TabBar.tsx`（保留均分三工具与连接状态入口，勿恢复左下角日志入口）、`FaultAlertDialog.tsx`（保留自然中文首屏、折叠技术详情与两个操作按钮）。

### 必须保持稳定的核心接口与安全契约（纯视觉改造切勿改动）
1. **出站安全与统一羁绊契约**：`src/utils/supportSearchPolicy.ts`（`sanitizeTaskForPersonalMode`、`resolveUnifiedBondPolicy`、`applyPersonalModePipelineGuards`、`validatePersonalModeTaskSafety`）与 `src/stores/helpers.ts` 的 6 个 `LOCAL_EXTENSION_*` 白名单键。
2. **关键 `data-testid` 锚点**：`farming-mode-normal`、`farming-mode-finale`、`bond-ten-plus-*`、`bond-nine-*`、`bond-rot-avatar-grid`、`bond-rot-open-picker`、`bond-open-screencap-btn`、`fault-alert-dialog`、`fault-alert-export-btn`、`fault-alert-ack-btn`、`fault-alert-details-toggle`、`settings-export-latest-bug-btn`、`footer-running-stage`、`farming-confirm-modal`（自动化回归与 E2E 依赖；旧 `nav-logs-btn`、`nav-logs-unread-badge`、`utility-drawer-logs`、`logs-tab-bugs` 已正式废弃移除）。
3. **跨层事件与命令契约**：
   - 执行端进度与阶段诊断协议：`focus.asterloop_farming_progress`（`root_task_id` / `battle` / `completed` / `target` / `reason`）与 `focus.asterloop_stage`（`stage` / `node` / `status` / `duration_ms` / `retries` / `error_code` / `active_label`）；
   - Tauri 命令与 HTTP 桥接：`open_screencap_dir`、`/api/bug-report/*`、`bug_report_*`、`bug_report_resize_alert_window`、`bug_report_sync_alert_ui`、`/api/asterloop-update/*`；
   - 上游只读隔离：`announcementService.ts` / `updateService.ts` 禁止下载或安装 MaaFgo 上游包。
4. **运行期状态与脚本边界**：`agent-patches/agent/custom/auto_battle_repeat_action.py` 中的 `settled / retry_entry / resumed / success_count` 判定、`连续出击_继续`（2000ms）与 `进本-选择助战`（1500ms）等待值，以及 `src-tauri/scripts/apply_asterloop_update.ps1` 的 `$installCommitted` 提交边界。
