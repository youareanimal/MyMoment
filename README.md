<a id="readme-top"></a>

<div align="center">

<img src="./icons/icon.png" alt="MyMoment Vault" width="108" />

# MyMoment Vault

**Your games. Your moments. One place.**

国服英雄联盟与无畏契约的一站式本地录像管理工具。

[![Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white)](https://github.com/youareanimal/MyMoment)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app/)
[![React 19](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![GitHub Releases](./docs/badges/releases.svg)](https://github.com/youareanimal/MyMoment/releases)

[下载正式版](https://github.com/youareanimal/MyMoment/releases/latest) · [全部版本（含预览版）](https://github.com/youareanimal/MyMoment/releases) · [问题反馈](https://github.com/youareanimal/MyMoment/issues)

</div>

---

- [👋🏻 项目简介](#intro) · [✨ 特性一览](#features) · [🖼️ 界面演示](#screenshots) · [📥 下载与升级](#download) · [🔐 隐私与安全](#security) · [🚀 从源码构建](#build) · [📚 文档与声明](#docs)

<a id="intro"></a>

## 👋🏻 项目简介

MyMoment Vault 面向使用国服英雄联盟「英雄时刻」与无畏契约「无畏时刻」的玩家，集中收录、整理、查看和管理游戏客户端已经录制的本地视频。

录像无需复制到软件专用目录，索引和管理信息保存在本机。软件不会录屏、启动游戏或修改游戏客户端。

> 下文介绍当前主线与最新预览版功能，较早的正式版可能尚未包含部分特性。

<a id="features"></a>

## ✨ 特性一览

|  |  |
| :--- | :--- |
| **🎮 双游戏录像库**<br>统一管理英雄联盟与无畏契约。自动发现官方录像目录，也支持手动添加历史目录。 | **👥 多账号管理**<br>按游戏、账号、日期和对局自动分组，支持账号切换、手动别名、搜索与筛选。 |
| **📊 对局战绩**<br>从可核实的本地索引和日志获取英雄、特工、皮肤、地图、模式、胜负、KDA 等资料。 | **🔗 对局关联**<br>有可靠证据时将全场录像和高光归入同一场对局，自动补齐资料；无法确认则保留未知。 |
| **🏹 特殊模式**<br>支持自定义游戏、靶场、异变轮战等模式。资料不完整的正常录像仍可收录。 | **🔄 自动同步**<br>增量同步、文件稳定性检查、离线识别及索引恢复，不要求重新建立整个录像库。 |
| **▶️ 内置视频预览**<br>可调整大小并记忆窗口尺寸，支持两套预览布局、播放进度、音量及可核实的击杀事件定位。 | **🖼️ 自动封面**<br>优先使用原生封面，缺失时通过 Windows 自带媒体组件生成缩略图，无需额外安装 FFmpeg。 |
| **🏷️ 录像整理**<br>收藏、标签、自定义分类、隐藏与恢复，支持单条或批量操作、在资源管理器打开位置。 | **🧹 重复录像清理**<br>核对内容与文件身份后提供清理计划，优先保留有战绩、收藏或标签的录像，确认后移至回收站。 |
| **🛠️ 异常录像修复**<br>缺少 MP4 moov 索引时，可借助健康参考录像进行单条或批量修复。 | **📦 存储管理**<br>统计磁盘占用，支持导出、复制归档及符合条件的录像目录跨盘迁移与回迁。 |
| **⬆️ 一键更新**<br>[CloudBase 优先、GitHub Releases 备用](docs/cloudbase-release-mirror.md)，区分正式版与预览版。更新检测直连，下载安装包跟随系统代理，支持安全校验、重启及失败回滚。 | **📋 更新与诊断**<br>跨版本更新说明倒序汇总，显示真实下载进度、失败原因和 GitHub 限流恢复时间。 |
| **🗺️ 角色与地图素材**<br>按需加载皮肤居中海报、角色头像及地图素材，识别炫彩父皮肤；支持缓存和素材重载。 | **🎨 外观设置**<br>可按游戏调整主题、背景、遮罩及横幅显示，英雄联盟地图图片可选。 |

### 🛠️ 异常录像修复

- 按需使用可选的开源 untrunc 引擎，首次下载需确认并校验；之后可离线使用，不上传录像。
- 优先推荐兼容的健康参考录像，无法可靠匹配时可手动选择。
- 修复结果默认在原目录另存，保留原件；可选择收录修复副本，或在明确确认且备份完成后替换原文件。
- 修复并非对所有损坏文件都有效，建议先预览验证。

### 📦 游戏素材与缓存

优先使用腾讯国服 CDN，按素材实际情况使用 CommunityDragon 与 Riot 官方等公开来源。两款游戏各有 512 MiB 素材缓存，支持仅使用本地素材与缓存。网络异常不影响已保存本地视频的播放。

<a id="screenshots"></a>

## 🖼️ 界面演示

> 以下截图来自当前主线实际 Web 前端，采用模拟账号、战绩、文件路径和演示录像，不包含用户实机录像。

### 英雄联盟录像库

![英雄联盟录像库](./docs/screenshots/01-lol-library.webp)

### 无畏契约录像库

![无畏契约录像库](./docs/screenshots/02-valorant-library.webp)

### 录像预览

![录像预览与对局信息](./docs/screenshots/03-recording-preview.webp)

### 异常录像修复

![异常文件列表与录像修复入口](./docs/screenshots/04-repair-library.webp)

<a id="download"></a>

## 📥 下载与升级

1. 在 [GitHub Releases](https://github.com/youareanimal/MyMoment/releases) 下载 `MyMoment-*-win64-portable.zip`。标有 **Pre-release** 的为预览版；不要下载自动生成的 Source code 压缩包。
2. 解压完整 ZIP 后运行 `MyMoment.exe`，无需安装。发布页提供 SHA-256 校验文件。
3. 首次使用可在「设置中心 → 录像目录」查看扫描状态或添加目录。用户数据默认位于 `%LOCALAPPDATA%\MyMoment`。
4. 升级可使用「设置中心 → 更新与关于」的「下载并重启更新」。从尚未包含独立更新器的旧版升级时，请退出旧版，手动下载并解压完整便携包。

系统要求：Windows x64、WebView2 Runtime。Windows N 版如遇视频无法解码，请检查媒体功能包。

<a id="security"></a>

## 🔐 隐私与安全

- 仅在必要时读取本地录像相关数据，不读取登录凭据或游戏进程内存，不上传录像或日志。
- 软件的联网功能用于获取公开游戏素材、更新信息及经用户确认的额外组件；本地录像仍可离线播放。
- 录像关联以可核实的账号、对局标识、路径及文件身份为依据；信息缺失或冲突时不擅自补全。
- 文件删除、归档、迁移和修复替换均受路径、身份、完整性等安全检查约束。请勿手动删除软件创建的 NTFS 目录联接或迁移目标；回迁前保持目标盘在线并确认空间。

<a id="build"></a>

## 🚀 从源码构建

前端：React 19、TypeScript、Tailwind CSS。后端：Tauri 2、Rust、SQLite。

需要 PowerShell 7、Node.js 22、Rust stable MSVC x64、Visual Studio C++ 构建工具、Windows SDK 和 WebView2 Runtime。

```powershell
npm ci
npm run build
cargo test --locked --release
cargo build --locked --release --bins
```

可独立构建及测试命令行扫描器：

```powershell
cargo test --locked --no-default-features
cargo build --locked --release --no-default-features --bin moment-scan
```

命令行示例：

```powershell
./moment-scan.exe --help
./moment-scan.exe --library ./sample-index --duplicates
```

`--lol` 和 `--val` 分别添加本地录像目录；`--library` 指定索引目录。建议避免同时对同一索引执行多个扫描。手动导入 WebM 时，扫描器仍可能需要程序同级 `tools` 目录中的可选 FFprobe，仅用于读取媒体属性。

<a id="docs"></a>

## 📚 文档与声明

| 文档 | 内容 |
| :--- | :--- |
| [THIRD-PARTY.md](./THIRD-PARTY.md) | 第三方依赖及工具说明 |
| [ARTWORK-NOTICES.md](./ARTWORK-NOTICES.md) | 游戏素材来源及使用说明 |
| [src/schema.sql](./src/schema.sql) | 本地 SQLite 索引结构 |

MyMoment Vault 是独立开发的本地录像管理工具，与腾讯、Riot Games、WeGame、WonderfulUI 无隶属关系。游戏图像、角色、地图、名称及商标归相应权利人所有。源码公开不代表授权再分发游戏美术或商标。

欢迎通过 [GitHub Issues](https://github.com/youareanimal/MyMoment/issues) 反馈问题或提出建议，也欢迎参与代码贡献。

---

<p align="center"><sub>MyMoment Vault · 把每一场对局留在这里。</sub></p>
