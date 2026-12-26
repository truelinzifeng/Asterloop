<p align="center">
  <img src="./assets/Asterloop.png" alt="星回 Asterloop" width="104" height="104" />
</p>

<h1 align="center">星回 Asterloop</h1>

<p align="center">面向 FGO 日常周回、终章柱子战与账号管理的 Windows 个人工作台</p>

<p align="center">
  <a href="https://github.com/truelinzifeng/Asterloop/releases/download/v1.5.0/Asterloop-v1.5.0-win-x86_64-portable.zip">下载 v1.5.0 · Windows x64 便携版</a> ·
  <a href="https://github.com/truelinzifeng/Asterloop/releases/tag/v1.5.0">更新日志与签名文件</a> ·
  <a href="./NOTICE.md">上游归属</a>
</p>

解压后运行 `Asterloop.exe`。手动升级时请先退出旧程序，备份并保留 `config/` 和 `debug/`，将压缩包内 `Asterloop/` 的内容覆盖到原程序所在目录。星回也可通过左下角铃铛检查更新，校验发布签名和文件完整性。

## 重复刷取

**运行进度**随真实胜场更新。底栏显示已完成场数、百分比、剩余场数和当前阶段。首胜后按最近最多五次有效间隔估算平均用时与剩余时间，跳过仓满整理和异常长间隔。战败、撤退与进本重试不计场，胜利后停在羁绊画面仍计入。切页保留进度，结束后定格，新一轮启动才归零。


选好本地编队方案，核对游戏内队伍，再从底栏设置场数、苹果和茶壶。中栏展示六个号位的规则标记和有序候补队列，右栏依次放置周回模式、羁绊处理和常规战斗设置。

| 普通周回与柱子战 | 生效方式 |
| --- | --- |
| 共享 | 主动修改羁绊规则、候补来源、自定义名单、手动覆盖的助战或策略、苹果、茶壶、跳过剧情时，两边一起更新。单纯切换模式不会覆盖旧设置。 |
| 各自保留 | 两边分别记住本地方案和场数。普通周回独立设置编队限制，柱子战单独设置启动位置、满仓出售种火和返回原关。 |
| 沿用方案 | 候补名单、助战和战斗策略随当前模式所选方案读取。 |

**换人**可分别为升至 9 级和 10 级以上指定 1–6 号位。助战位、空位不参与换人。旧方案不会自动授权前排，勾选前请核对技能和宝具顺序。10–15 级达成时自动留图。

**启动确认**集中展示本轮队伍、候补顺序和触发条件，突出提示出售 5★ 种火与消耗梦火。弹窗内的任务参数默认仅本轮生效，勾选「同时保存到常用配置」才会写回。取消或关闭会丢弃本次修改。

## 我的账号库

在左栏第四项选择或拖入完整的 `toplogin`、`.json` 或 `.txt` 文件，支持明文 JSON 和 URL 转义的 Base64。星回不内置抓包代理。

**本地抓包助手**随包放在 `tools/capture/`。默认输出目录为 `%LOCALAPPDATA%\Asterloop\capture`。将可信的外部 Chaldea 工具放在该目录的 `Chaldea/` 子目录中，入口命名为 `start.cmd`，即可通过助手启动。使用 MuMu 12 导出后，在账号库导入最新文件。也可改选其他脚本和输出目录。第三方工具需单独安装，实际输出位置请在工具内设到同步目录之外。

- **从者**可按名称、职介、星级筛选，查看等级、宝具、羁绊和可选的主动技能。**素材**可按名称、分类查找或按数量排序。
- **换人选将**支持「仅看已持有」「隐藏已满羁绊」及羁绊升降序。尚未导入时仍可使用完整图鉴。
- 快照按区服保存在本机，展示最近一次导入的数据，刷取中不会实时扣减。原文件由用户保管，请将外部工具和抓包输出放在同步目录之外。

## 其他入口

「无限池」与「友情与搓丸子」保留独立设置。自动喂从者前可先测试目标选择。其余常用任务可从「更多」固定到左栏，共用设备连接。

<details>
<summary>早期版本界面参考</summary>

| 普通周回 | 终章柱子战 |
| --- | --- |
| ![普通周回](./docs/screenshots/01_farming_normal.png) | ![柱子战](./docs/screenshots/02_farming_pillar_5star.png) |

</details>

## 构建与验证

使用 Node.js 22、pnpm 10、Rust stable 和 Windows MSVC 工具链。安装依赖后按 [Windows 构建流程](./.github/workflows/build-windows.yml) 将前端、主程序和 `agent-patches/` 与 MaaFgo v2.0.66 运行时组装。

```bash
pnpm install --frozen-lockfile
pnpm tauri build --no-bundle --target x86_64-pc-windows-msvc
```

[GitHub Actions](https://github.com/truelinzifeng/Asterloop/actions/workflows/build-windows.yml) 在 Windows 上验证便携包启动、内嵌页面和隔离更新流程。实际模拟器连接、游戏画面识别及外部脚本仍需在对应设备上确认。

星回基于 [MaaFgo](https://github.com/xlxyvergil/MaaFgo)、[MXU](https://github.com/MaaXYZ/MXU) 与 [MaaFramework](https://github.com/MaaXYZ/MaaFramework) 独立定制，非上游官方发行版。感谢 [Atlas Academy](https://atlasacademy.io/) 提供游戏资料。项目采用 [AGPL-3.0](./LICENSE)，详见 [NOTICE.md](./NOTICE.md)。
