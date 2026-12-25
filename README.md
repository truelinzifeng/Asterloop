<p align="center">
  <img src="./assets/Asterloop.png" alt="星回 Asterloop 图标" width="112" height="112" />
</p>

<h1 align="center">星回 Asterloop</h1>

<p align="center">
  面向 FGO 日常周回、终章柱子战与搓丸子的个人桌面工作台（基于 <strong>MaaFgo v2.0.66</strong> / <strong>MXU</strong> / <strong>MaaFramework</strong>）
</p>

<p align="center">
  <a href="https://github.com/truelinzifeng/Asterloop/releases/latest"><img alt="Download Windows x64" src="https://img.shields.io/badge/Windows_x64-下载最新便携包-0078D6?style=for-the-badge" /></a>
  <a href="./LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=for-the-badge" /></a>
  <a href="./NOTICE.md"><img alt="Upstream: MaaFgo v2.0.66" src="https://img.shields.io/badge/MaaFgo-v2.0.66-teal?style=for-the-badge" /></a>
</p>

> **声明**：星回 Asterloop 是基于 [xlxyvergil/MaaFgo](https://github.com/xlxyvergil/MaaFgo)、[MXU](https://github.com/MaaXYZ/MXU) 与 [MaaFramework](https://github.com/MaaXYZ/MaaFramework) 改造的个人定制发行版，**并非 MaaFgo 或 MXU 官方项目**。上游归属、许可证及局部 Agent 补丁说明见 [NOTICE.md](./NOTICE.md)。

---

## 快速下载（Windows x64 绿色版）

- **最新预发布页**：<https://github.com/truelinzifeng/Asterloop/releases/tag/v1.2.0-rc.1>
- **Windows x64 便携包直达**：[`Asterloop-v1.2.0-rc.1-win-x86_64-portable.zip`](https://github.com/truelinzifeng/Asterloop/releases/download/v1.2.0-rc.1/Asterloop-v1.2.0-rc.1-win-x86_64-portable.zip)（附 [`SHA256SUMS.txt`](https://github.com/truelinzifeng/Asterloop/releases/download/v1.2.0-rc.1/SHA256SUMS.txt) 与 Ed25519 签名清单）
- 解压后双击目录内的 **`Asterloop.exe`** 即可使用（Windows 10/11 通常已自带 WebView2 Runtime）。

---

## 界面预览

| 普通周回（完整编队预览与收放方案卡） | 终章柱子战（方形头像拖拽调序与触发条件浮层） |
| --- | --- |
| ![普通周回](./docs/screenshots/01_farming_normal.png) | ![柱子战](./docs/screenshots/02_farming_pillar_5star.png) |

| 柱子战执行确认弹窗（同序头像与准确回合） | 铃铛（星回自身更新与只读 MaaFgo 公告） |
| --- | --- |
| ![确认弹窗](./docs/screenshots/03_pillar_confirm_modal.png) | ![星回更新](./docs/screenshots/05_bell_asterloop_update.png) |

---

## 核心特性与入口结构

左侧导航采用单实例共享设备连接结构，运行任务期间切换页面不会中断当前任务：

- **三个固定功能**：`重复刷取`（含普通周回与终章柱子战）、`无限池`、`友情与搓丸子`。
- **可固定的附加功能**：可将高频使用的任务（如 `幕间与强化`、`自动主线物语` 等）一键固定到左栏随时切换。
- **「更多」任务库**：收纳其余可用任务，按需展开编辑或固定至左栏（`地狱的试炼` 固定置底）。

### 主要增强点
1. **友情与搓丸子 · 自动喂从者**：
   - 点击目标从者栏弹出可视化选人窗口，支持头像展示、名称/昵称/图鉴号搜索、职阶与星级筛选；
   - 确认后直接显示头像、名称与职阶，目标等级（`1–120`）可直接编辑，关闭开关后保留选择但不执行；
   - 内置「仅测试从者选择」入口，可先核验从者定位而不消耗任何素材。
2. **终章柱子战 · 羁绊换人与满仓售种火**：
   - 右栏直接配置「羁绊换人」（`关闭` / `沿用方案` / `本任务设置`），沿用方案时可预览名单、进入编队编辑或一键「转为本任务修改」而不改写原编队；
   - 支持后排 `4`、`5`、`6` 号位独立选择，触发条件支持 `满绊` 与指定 `9–15` 级多选（升至 `10/11` 命中指定 10 级、单选满绊时不命中；未新升级不重复触发）；
   - 候选名单改为清晰方形从者头像，支持直接拖拽调序（松手即保存、不误开弹窗）与悬停查看姓名/职阶，点头像或 `+` 打开选人库完整增删与排序（支持超过 3 人完整传入）；
   - 「触发条件」收成单行下拉浮层，支持连续勾选 `满绊` 与 `9–15` 级并按需查看规则说明；命中后离开结算画面前自动留图至 `debug/screencap/`（末场同样留图），有下一场才按序替补后排；
   - 满仓时出售种火默认关闭，支持独立勾选 `3★` / `4★` / `5★` 任意非空组合，仅出售经验值种火。
3. **星回自身更新与只读 MaaFgo 公告**：
   - 左下角铃铛区分「星回更新」与只读「MaaFgo 公告」（不恢复 MaaFgo 覆盖更新）；
   - 星回仅识别 `truelinzifeng/Asterloop` 公开 Releases 中的便携包，支持启动后后台静默检查、下载至同步目录外、校验 Ed25519 发布签名与 SHA-256，并在任务结束、编辑保存且程序正常退出后剥去外层目录整套替换（保留 `config/`、编队、草稿与截图，失败自动回滚，支持关闭自动更新与手动检查）。
   - 按 `CN` / `JP` 独立缓存从者、礼装、御主礼装、道具名称与缺图（NTFS 原子覆盖写入、断网保留旧缓存）。

---

## 迁移旧版配置与编队

如需从旧版 MaaFgo 或上一版 Asterloop 迁移个人设置与编队方案，请先完全退出旧程序，再从旧目录的 `config/` 复制以下实际文件到新目录的 `config/`：

- **`config/mxu-MaaFgo.json`**：主界面配置、任务参数与设备连接记录；
- **`config/Battle/`**：本地保存的 Chaldea 战斗方案 `.json` 文件；
- **`config/BattleEditor/`**（可选）：编队编辑器本地库与草稿记录。

> 建议保留旧目录完整备份；若需重置在线资料缓存，只需删除 `config/cache/game_data/` 后重启即可。

---

## 验证状态与未实测项说明

| 验证维度 | 当前状态 | 说明 |
| --- | --- | --- |
| **Windows x64 启动与隔离更新器** | **已实测（GitHub Actions `windows-latest`）** | 原生编译 `Asterloop.exe`、嵌入前端、加载 `v2.0.66`、Atlas CN 刷新与缺图补图、单实例互斥、Ed25519 签名与隔离便携包整套更新（剥外层目录+保留配置/编队/草稿/截图+失败回滚）均通过 |
| **自动化逻辑与 Agent 回放** | **已验证（隔离环境）** | 搓丸子选人/目标等级/仅测试从者选择参数校验；柱子战指定 10 级（`10/11` 命中 vs 单选满绊不命中、未新升级不重复触发、末场留图、同场多人单图去重、>3 候选按序替换）与 3★/4★/5★ 种火过滤回放通过 |
| **真实模拟器 ADB 连接** | **待实机确认** | 构建环境无 Android 模拟器，ADB 实连与真机截图分辨率适配需在 Windows 实机确认 |
| **真实游戏内实机运行** | **待实机确认** | 柱子战满仓出售 5★ 种火与返回原关续打、真实游戏内指定等级（10~15 级）结算 OCR 截图与换人、自动喂从者真机定位与升级、Windows 内嵌战斗编辑器保存返回均需在实机首轮观察确认 |

---

## 从源码构建（开发者）

前置依赖：Node.js 20+、`pnpm` 10+、Rust Stable Toolchain（Windows 需 MSVC Build Tools 与 WebView2）。

```bash
pnpm install --frozen-lockfile
npx tsc --noEmit
npx tsx --test tests/round5FinaleNavGameData.test.ts
pnpm tauri build --no-bundle --target x86_64-pc-windows-msvc
```

编译完成后，将 `src-tauri/target/x86_64-pc-windows-msvc/release/Asterloop.exe` 与仓库内 `agent-patches/` 覆盖至解压后的官方 `MaaFgo-win-x86_64-v2.0.66-MXU.zip` 运行目录（并移除旧 `mxu.exe`/`MaaFgo.exe`）即可得到完整绿色便携包。

---

## 开源许可与致谢

本项目遵循 **AGPL-3.0** 协议（见 [LICENSE](./LICENSE)），感谢 [xlxyvergil/MaaFgo](https://github.com/xlxyvergil/MaaFgo)、[MaaXYZ/MXU](https://github.com/MaaXYZ/MXU)、[MaaXYZ/MaaFramework](https://github.com/MaaXYZ/MaaFramework) 与 [Atlas Academy](https://atlasacademy.io/) 社区的开源贡献。
