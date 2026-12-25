<p align="center">
  <img src="./assets/Asterloop.png" alt="星回 Asterloop 图标" width="112" height="112" />
</p>

<h1 align="center">星回 Asterloop</h1>

<p align="center">
  面向个人日常周回与终章柱子战的 FGO 自动化桌面工作台（基于 <strong>MaaFgo v2.0.66</strong> / <strong>MXU</strong> / <strong>MaaFramework</strong>）
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" /></a>
  <a href="./NOTICE.md"><img alt="Upstream: MaaFgo v2.0.66" src="https://img.shields.io/badge/MaaFgo_Resources-v2.0.66-teal.svg" /></a>
  <img alt="Platform: Windows x64" src="https://img.shields.io/badge/Platform-Windows_x64-0078D6.svg" />
</p>

> **声明**：星回 Asterloop 是基于 [xlxyvergil/MaaFgo](https://github.com/xlxyvergil/MaaFgo)、[MXU](https://github.com/MaaXYZ/MXU) 与 [MaaFramework](https://github.com/MaaXYZ/MaaFramework) 改造的个人定制发行版，**并非官方项目**。请勿就本项目的界面修改向 MaaFgo 或 MXU 上游仓库反馈问题；上游归属与改动清单见 [NOTICE.md](./NOTICE.md)。

---

## 界面预览

| 普通周回（自动编队与细项） | 终章柱子战（满仓售种火 3★/4★/5★） |
| --- | --- |
| ![普通周回](./docs/screenshots/01_farming_normal.png) | ![柱子战](./docs/screenshots/02_farming_pillar_5star.png) |

| 执行前二次确认弹窗（仅售 5★ 种火示例） | 「更多」任务库 |
| --- | --- |
| ![确认弹窗](./docs/screenshots/03_pillar_confirm_modal.png) | ![更多任务库](./docs/screenshots/04_more_library.png) |

---

## 核心特性

- **单实例四入口工作台**：共享同一设备连接与区服设置，包含 `重复刷取`、`无限池`、`友情与搓丸子`、`幕间与强化` 与 `更多`，运行期间切换页面不中断当前任务。
- **紧凑无干扰布局**：移除常驻右侧实时监视栏与顶部装饰横幅；左下角按需打开设备连接、运行日志与历史记录；底部常驻加大操作栏便于高频操作。
- **终章柱子战深度整合**：
  - 在 `重复刷取` 内直接切换 `普通` / `柱子战`。
  - 支持明确选择启动位置：`助战 / 编队页` 或 `主界面 / 地图`；需要导航或满仓返回时，支持选择已知点位 / 手动填写与副本顺序，切换点位自动要求重新核对顺序。
  - **满仓时出售种火（默认关闭）**：支持独立勾选 `3★` / `4★` / `5★` 任意非空组合，开启后必须通过执行确认弹窗核对星级与返回目标；底层仅触发单批经验值种火贩卖，**绝不出售从者、礼装或锁定卡片**，且与 `无限池`、`搓丸子` 参数完全隔离。
- **按区服隔离的在线游戏资料与按需补图（仅展示）**：从 [Atlas Academy](https://api.atlasacademy.io) 公开接口拉取当前区服（CN / JP）从者、礼装、御主礼装、道具名称与本地缺失卡图并持久化至本地磁盘缓存，断网时自动保留上次有效缓存，绝不改动上游业务识别图。
- **只读上游公告**：停用自动下载与覆盖更新，可在 `设置 → 更新` 中随时查看上游 MaaFgo 发布说明。

---

## Windows x64 绿色版使用指南

### 1. 下载与解压
1. 前往本仓库 [Releases](https://github.com/truelinzifeng/Asterloop/releases) 页面，下载最新的 `Asterloop-*-win-x86_64-portable.zip` 与 `SHA256SUMS.txt`。
2. 建议将压缩包解压到**独立的新目录**（例如 `D:\Games\Asterloop\`），**不要直接覆盖旧版 `MaaFgo` 目录**。
3. 可选校验哈希（PowerShell）：
   ```powershell
   Get-FileHash .\Asterloop-v1.0.0-rc.1-win-x86_64-portable.zip -Algorithm SHA256
   ```

### 2. 启动运行
- 双击目录内的 **`Asterloop.exe`** 启动。
- 首次启动需要系统已安装 Microsoft Edge WebView2 Runtime（Windows 10/11 通常已内置；若缺失程序会自动提示安装）。
- 在左下角点击设备连接卡片，选择模拟器 ADB 端口并确认区服（如国服 `CN`）即可使用。

### 3. 迁移旧版个人配置与方案（可选）
- 若需沿用旧版 MaaFgo 的个人配置与战斗方案，请先关闭程序，再将旧版 `config\config.json` 与 `config\battle_schemes\`（或原方案目录）**复制**到 `Asterloop\config\` 中；请务必保留旧目录作为备份。

### 4. 柱子战与 5★ 种火出售注意事项
- **启动位置**：
  - 选 `助战 / 编队页` 且未开满仓售种火时，直接从当前助战选择或编队确认界面开刷，无需填地图点位；
  - 选 `主界面 / 地图` 或开启 `满仓时出售种火` 时，必须确认返回点位与副本顺序（回关时优先重进「上次执行」，找不到再按所选副本顺序进入）。
  - **不支持在战斗进行中直接启动柱子战**。
- **5★ 种火出售**：默认关闭；勾选 `5★` 后会在确认弹窗清晰标明本次出售范围（例如 `仅售 5★ 种火`），QP 满默认停止（可按需切换继续）。请首次在游戏内观察一轮确认符合预期后再长时间挂机。

---

## 当前已知限制与待实机验证项

- 当前 `v1.0.0-rc.1` 标记为 **Pre-release（预发布）**：已完成 GitHub Actions `windows-latest` 原生编译、便携包组装与无模拟器基础启动/接口/缓存烟雾测试，以及 macOS 隔离环境下的前端/Agent 闭环校验。
- 以下项目仍需在真实 Windows 桌面与模拟器环境中实机确认：
  1. 真实 Windows 10/11 100% / 125% / 150% DPI 下的窗口标题栏、托盘图标与任务栏图标表现；
  2. 真实模拟器（MuMu / 雷电等）连接、真实游戏内柱子战满仓出售 5★ 种火及返回原关续打实机运行；
  3. 真实 Windows 环境下内嵌战斗编辑器的保存与返回交互。

---

## 故障排查与恢复

- **程序无法启动或界面异常**：可检查同目录下的 `debug\logs\` 日志文件；如需重置缓存，删除 `config\cache\game_data\` 后重启即可重新生成，不影响个人配置。
- **回退旧版**：由于推荐解压至独立目录，如遇任何异常直接关闭 `Asterloop.exe` 并改回原目录运行旧版 `MaaFgo.exe` 即可，原目录文件与配置不受任何影响。

---

## 从源码构建（开发者）

前置依赖：Node.js 20+、`pnpm` 10+、Rust Stable Toolchain（Windows 需 MSVC Build Tools 与 WebView2）。

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm tauri build --no-bundle --target x86_64-pc-windows-msvc
```

编译产物位于 `src-tauri/target/x86_64-pc-windows-msvc/release/Asterloop.exe`。将该可执行文件放入解压后的官方 `MaaFgo-win-x86_64-v2.0.66-MXU.zip` 运行目录并移除旧 `mxu.exe`/`MaaFgo.exe` 即可组成完整绿色便携包。

---

## 开源许可与致谢

- 本项目遵循 **AGPL-3.0** 协议（见 [LICENSE](./LICENSE)）。
- 衷心感谢 [xlxyvergil/MaaFgo](https://github.com/xlxyvergil/MaaFgo)、[MaaXYZ/MXU](https://github.com/MaaXYZ/MXU)、[MaaXYZ/MaaFramework](https://github.com/MaaXYZ/MaaFramework) 与 [Atlas Academy](https://atlasacademy.io/) 社区的开源贡献。
