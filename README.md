<a id="readme-top"></a>

<div align="center">

<img src="./icons/icon.png" alt="MyMoment" width="108" />

# MyMoment

**Your games. Your moments. One place.**

把英雄联盟与无畏契约的本地录像，收进一个地方。

[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white)](https://github.com/youareanimal/MyMoment)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app/)
[![React 19](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![GitHub Release](https://img.shields.io/github/v/release/youareanimal/MyMoment?style=flat-square)](https://github.com/youareanimal/MyMoment/releases/latest)

[下载 Windows 正式版](https://github.com/youareanimal/MyMoment/releases/latest) · [全部版本（含 Preview）](https://github.com/youareanimal/MyMoment/releases) · [源码仓库](https://github.com/youareanimal/MyMoment) · [问题反馈](https://github.com/youareanimal/MyMoment/issues)

</div>

---

#### TOC

- [👋🏻 项目简介](#intro)
- [📥 下载与升级](#download)
- [✨ 特性一览](#features)
- [🖼 外观与游戏素材](#appearance)
- [🚀 从源码构建](#build)
- [🔄 运行与数据流](#flow)
- [⌨️ 命令行](#cli)
- [🔐 安全与兼容性](#security)
- [📂 整目录迁移](#migrate)
- [🧪 测试](#test)
- [📚 文档与声明](#docs)
- [🤝 参与贡献](#contributing)

<a id="intro"></a>

## 👋🏻 项目简介

MyMoment 是一个 **Windows x64 国服录像库**。它只读取英雄联盟和无畏契约已生成的本地视频，不录屏，不启动游戏。

前端使用 React、TypeScript、Tailwind CSS 以及基于 Radix 的本地组件，后端使用 Tauri 2、Rust 和 SQLite。

- 昵称可从能核实的本地录像记录补齐，手动别名仍优先。
- 两款游戏原生录制目录中的新长录像会延迟收录；已确认临时消失的未整理条目不会堆进离线列表，程序不删除原片。
- 手动添加历史目录的入口在「设置中心 → 录像目录 → 添加目录」。

[![][back-to-top]](#readme-top)

<a id="download"></a>

## 📥 下载与升级

1. 打开[最新正式版](https://github.com/youareanimal/MyMoment/releases/latest)，下载 `MyMoment-*-win64-portable.zip`。要试用预览版，请到[全部版本](https://github.com/youareanimal/MyMoment/releases)选择标有 **Pre-release** 的版本。不要下载自动生成的 Source code 压缩包。
2. 解压整个 ZIP，再运行其中的 `MyMoment.exe`；无需安装。Release 同时提供 `.sha256` 校验文件。
3. 升级时先退出旧版，再解压新版运行。录像和位于 `%LOCALAPPDATA%\MyMoment` 的本地索引不会被便携包覆盖。从没有独立更新器的旧版（包括 v0.2.9.28）首次升级时，请手动解压包含 MyMoment.exe、moment-scan.exe、updater.exe 的完整便携包。之后可在「设置中心 → 更新与关于」检查更新，选中版本后下载并重启。

`main` 的发布由 GitHub Actions 构建，标签格式为 `v<版本>.<run_number>`。

[![][back-to-top]](#readme-top)

<a id="features"></a>

## ✨ 特性一览

|                                                                                               |                                                                                                                 |
| :-------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **🎮 双游戏切换**<br>顶部切换英雄联盟（暗红）或无畏契约（冷蓝紫），并用账号卡选择各自的录像。 | **🗂 自动分组**<br>录像按游戏、账号、日期和对局分组；紧凑模式可展开单场。                                        |
| **🎯 列表筛选**<br>左侧「全部录像」可返回整个库；筛选覆盖列表而不改变布局。                   | **🧾 对局信息**<br>对局分组显示可核实的地图、模式、角色、时间及战绩；未识别的数据不猜测。                       |
| **▶️ 浮动预览**<br>点击录像播放；拖标题栏移动，拖右下角缩放。聚焦右下角后也可用方向键微调。                                       | **🔊 音量记忆**<br>音量滑块适用于两款游戏，并记住上次设定的音量；静音按钮不改变设定值。                         |
| **🪟 打开位置**<br>在 Windows 允许时激活对应资源管理器窗口。                                  | **👤 账号与别名**<br>找不到归属的录像在对应游戏的「未识别账号」分组；账号别名可手动设置，不查询游戏昵称或大区。 |
| **🖼 封面缩略图**<br>缺少封面时，使用 Windows 自带的媒体组件从录像取帧，无需安装 FFmpeg。                        | **🧹 异常对局**<br>无畏契约靶场、异变轮战可正常收录；损坏文件、自定义游戏等仍单列。详见「运行与数据流」。         |
| **🏷 本地管理**<br>收藏、标签、分类、隐藏状态只保存在本地索引。                                | **📦 整目录迁移**<br>可回迁的 NTFS 目录联接，详见下文。                                                         |

英雄联盟横幅的「已关联 · 缺少英雄资料」表示录像有对局号，但还无法确认英雄；「未关联对局」表示连对局号也没有可靠依据。同步会用本地明文游戏日志里的对局号和本机玩家 PUUID 补齐可证实的英雄、皮肤；日志不提供 KDA，没有同账号同局的可靠战绩就保留空白。

独立整场录像只有在录制时段与日志唯一对应、同一录像来源下还有该局的原生高光时才会归组。重连片段还要求明确的重连日志和另一段时段内的官方高光；仅凭两条录像相邻不会合并。由此归组的录像仍不算「官方关联」。只更新 MyMoment 自己的索引，不改动游戏文件或录像。

无畏契约仅在本地无畏时刻生成日志中的同一任务明确记录了整场文件路径及对局 UUID 时自动归组，不按相邻录像、文件名时间单点或英雄头像猜测。原生同账号同对局目录可补有证据的特工、战绩和奖项；录像预览列出字段来源。官方索引轮换前保留经实际文件身份验证的旧资料，已验证的日志字段也按录像身份留存在 MyMoment 自己的本地库。日志轮换后显示为历史来源，遇到矛盾证据不再使用；文件替换或确认删除会清理。缺失的字段保持未知。不会上传日志，也不会把日志匹配计为官方视频索引关联。

[![][back-to-top]](#readme-top)

<a id="appearance"></a>

## 🖼 外观与游戏素材

在「设置中心 → 外观配置」可按游戏调整背景图、颜色、遮罩与英雄海报；地图、文字、面板模糊和条目布局两款共用。背景图可以选内置图、无背景图或本地图片；无畏契约也保留原默认和原版内置背景图。

右键对局横幅可选「地图显示」的四种图文组合，或把「海报显示」切成仅头像。与设置共用同一份偏好：地图跨游戏共享，海报只改当前游戏。菜单支持鼠标斜移、方向键、Enter 与 Esc。

「区域遮罩与面板模糊 → 菜单遮罩」默认 0%，通过面板模糊处理右键菜单、下载详情、同步提示及底部通知。顶部刷新按钮旁按真实扫描阶段显示索引状态；悬停可分开看已扫描文件数和两款游戏的索引来源、失败原因。预览窗口记住上次主动调整的大小；较小的屏幕会暂时缩小窗口。

素材先读本地缓存。联网时，英雄联盟按国服英雄 JSON 精确匹配皮肤或炫彩父皮肤，优先腾讯 CDN 的 Center IMG，再试同一皮肤的 Community Dragon 居中图；之后才回退到英雄原皮居中图与头像。无畏契约优先腾讯 CDN 的对应海报、方形头像和已核实地图，缺失时沿用原来源；英雄联盟地图及徽标保持原源，顶部两枚游戏标志取自拳头官网。每张图片可查看来源、真实下载进度与失败原因，单独重载不清空其他缓存。下载坏图不会覆盖此前可用的磁盘缓存。

可以导入外观 JSON（包括程序同目录的 `MyMoment-appearance.json`）。自定义图片和外观偏好只保存在本机，不进入发行包。

- **随包素材**：软件图标和内置背景图（英雄联盟 1 张、无畏契约 3 张）。不打包游戏标志、角色头像、皮肤海报或地图图标。
- **联网与缓存**：需要素材时先查本地缓存，未命中再后台请求 Riot 官方站点或 CommunityDragon 等公开素材源。英雄联盟和无畏契约各有 512 MiB 素材缓存。可在「设置中心 → 游戏素材」选择仅使用本地素材和缓存；断网仍可播放本地录像，尚未缓存的游戏素材可能不显示。
- **英雄联盟居中海报**：有皮肤时先用该皮肤的 Center IMG；若是炫彩，先在 CommunityDragon 英雄数据里匹配到父皮肤，再用父皮肤的 Center IMG。皮肤海报不可用时依次回退到默认英雄 Center IMG、英雄头像。没有皮肤时从默认英雄 Center IMG 起步。无畏契约不走这条回退链。

[![][back-to-top]](#readme-top)

<a id="build"></a>

## 🚀 从源码构建

需要 PowerShell 7、Node.js 22、Rust stable MSVC x64、Visual Studio C++ 构建工具、Windows SDK 和 WebView2 Runtime。首次构建需要从 npm 和 crates.io 获取锁文件指定的依赖。

```powershell
npm ci
npm run build
cargo test --locked --release
cargo build --locked --release --bins
```

输出为 Cargo 目标目录的 release 子目录。

**录像封面。** 优先显示游戏客户端同目录的封面；缺少时先读已有缩略图，再调用 Windows 媒体组件从这段录像中取帧。生成的 JPEG 缓存在 `%LOCALAPPDATA%\MyMoment\thumbnails`，不会改动录像。无需另装 FFmpeg，也不依赖另一款游戏。如果 Windows 本身无法解码这段视频，封面可能无法生成；Windows N 版请检查是否已安装媒体功能包。

**可选：FFprobe。** 手动导入 WebM 时，扫描器仍需要 `MyMoment.exe` 同级 `tools` 目录中的 `ffprobe.exe` 及其依赖。它只用于读取视频属性，不负责生成封面。来源参考 [THIRD-PARTY.md](./THIRD-PARTY.md)，不要指向游戏目录里的工具。

单独构建扫描器不需要 Node.js、网页资源或 Tauri 桌面组件。

```powershell
cargo test --locked --no-default-features
cargo build --locked --release --no-default-features --bin moment-scan
```

默认构建运行可见窗口。`smoke` 特性仅用于隔离的桌面测试，须指定独立的 `MOMENT_TEST_HOME`，并且隐藏窗口。正式交付不启用此特性。

[![][back-to-top]](#readme-top)

<a id="flow"></a>

## 🔄 运行与数据流

无畏契约的靶场和异变轮战不一定记录具体特工，缺少特工名不代表录像损坏。旧库在下次同步时会重新归类，不用重建索引。若官方记录与原生录像目录中明确的账号或对局号矛盾，会提示「对局资料冲突」；真正缺少 MP4 索引等文件错误仍保留。

| 文件              | 负责                                                                                                                                                                                                                                                                                                                                                                            |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/discover.rs` | 检查标准视频库、固定及可移动本地磁盘的常见目录、两款游戏已关联路径以及用户手动选择的目录。自动来源按两套命名规则发现，手动来源按选择的游戏导入。目录深度上限分别为 5 和 14，跳过重解析点、缓存、渲染临时目录及 ROFL。                                                                                                                                                           |
| `src/aclos.rs`    | 按账号读取官方高光和可选快照。解码在内存中完成，索引只保存需要的业务字段，用户昵称使用本地别名。来源文件未变化时复用已有结果，解析或事务失败保留上次成功的元数据。不读登录缓存，不接入客户端通信。                                                                                                                                                                              |
| `src/icreate.rs`  | 英雄联盟按账号 GUID 和 12 位对局目录分组。record 子目录独立收录，近期高光优先使用同名 JPEG。读取独立的 iCreate wonderfulDb 对局数组。录像根目录、账号和对局 ID 必须一致。游戏时间由秒转为毫秒，击杀事件只采用与本场、本地玩家、视频时间范围及事件类型相符的锚点。未完成结算时胜负保持未知。缺少主库记录时尝试从同目录 e_d_ 文件交叉核对本场与本机账号，只有确认一致才补充信息。 |
| 索引              | 以规范化路径为主键，辅以 Windows 卷号与文件编号、大小及修改时间。同卷重命名可以保留管理信息。自行跨卷移动可能显示为旧文件离线和新文件入库。官方记录要求视频路径与大小匹配。                                                                                                                                                                                                     |
| `src/media.rs`    | 对 MP4 快读索引和视频轨。缺少 moov 等结构标记为异常，近期写入文件等候重扫。容器检查不代表逐帧完整性校验。                                                                                                                                                                                                                                                                       |
| `src/desktop.rs`  | 提供按录像 ID 授权的媒体请求与范围读取。先验证路径、文件标识、大小和时间，按需读取视频区间。notify 通知与定时补扫并用。前端不接收任意路径播放或执行命令的权限。                                                                                                                                                                                                                 |
| SQLite            | 表定义见 [src/schema.sql](./src/schema.sql)。用户配置写入功能关闭，settings_backups 保留为空。账号别名、收藏、标签、分类、隐藏状态、扫描进度和媒体散列只保存在本地索引。索引包含路径及账号标识，不应提交或公开上传。                                                                                                                                                            |

[![][back-to-top]](#readme-top)

<a id="cli"></a>

## ⌨️ 命令行

```powershell
./moment-scan.exe --help
./moment-scan.exe --library ./sample-index
./moment-scan.exe --library ./sample-index --duplicates
```

- `--lol` 与 `--val` 可分别追加本地文件夹。
- `--library` 指定自有索引目录，默认与桌面版共用 `%LOCALAPPDATA%\MyMoment`。建议避免同时对同一索引执行多个扫描。
- `--duplicates` 启用时，在汇总 JSON 之外再输出一段重复统计。

命令行输出汇总 JSON。无需管理员权限。

[![][back-to-top]](#readme-top)

<a id="security"></a>

## 🔐 安全与兼容性

- 不修改官方配置，不安装驱动，不打开游戏进程，不提供局域网服务。程序只操作自身数据和用户明确选择的视频文件。导出与归档仅创建副本，拒绝覆盖已存在的目标。回收站操作限定单个已登记文件，要求界面和系统再次确认，部分受保护目录只允许隐藏索引。
- 配置功能按每个版本和字段单独评估。必须先证明独立录制用户配置归属、字段含义与可写性，再验证退出时备份、读取生效和还原。当前两个适配器均不暴露写入操作。
- 设置中心仅在打开时按需读取 iCreate 的专用录制日志与 ACLOS 的 highlight 日志，主库已确认的最近账号可用于读取相应 iCreate 日志。仅在内存中提取录制字段。日志记录时间可能落后于当前设置。
- Windows x64 便携版在「设置中心 → 更新与关于」检查 [本仓库的 GitHub Releases](https://github.com/youareanimal/MyMoment/releases)，默认只检查正式版；勾选「包括预览版」才比较两种版本。自动检查不会下载或重启。首次升级到提供 `updater.exe` 的版本时，请手动下载并解压完整便携包。
- 只有通过 GitHub 发布接口提供的 SHA-256 校验的便携包才能安装。独立的 `updater.exe` 在主程序退出后只替换三个程序文件，不覆盖录像、索引、外观配置或缓存。若新版本无法启动，会尝试恢复并重启旧版。若遇到断电等中断，便携目录内的 `.mymoment-rollback-*/previous` 保留旧程序备份。

[![][back-to-top]](#readme-top)

<a id="migrate"></a>

## 📂 整目录迁移

`src/relocate.rs` 实现可回迁的 NTFS 目录联接。支持独立对局及 record 目录。只允许已收录 MP4 和 JPEG，阻止含事件文件、子目录、隐藏或异常项目的路径。移动前检查相关程序名称和文件稳定性，不读取进程内存。目标文件逐一新建、同步、SHA-256 比对，切换前保留原目录。验证成功后才清理已核对的旧副本。原路径保留为逻辑键，媒体服务只用已验证的物理文件。迁移记录保存在应用自己的 relocations 表。断电或中断后，在「存储管理」检查迁移记录，必要时恢复路径。额外副本需核对后自行处理。

同一目录内所有视频一起迁移，未来写入也会通过联接到达新位置。目标盘离线时原路径也不可用。不要手动删除联接、移动目标文件夹或重置索引。回迁前检查原盘空间。跨盘测试可通过 `MOMENT_TEST_VOLUME` 环境变量指定本地 NTFS 测试盘上的现有目录。测试只在自动创建的临时目录中写入合成样本。

[![][back-to-top]](#readme-top)

<a id="test"></a>

## 🧪 测试

Rust 单元与集成测试使用人工构造的容器头、临时目录和虚构账号。Windows 桌面播放验收须单独进行。

[![][back-to-top]](#readme-top)

<a id="docs"></a>

## 📚 文档与声明

| 文档                                             | 内容                                                   |
| :----------------------------------------------- | :----------------------------------------------------- |
| [THIRD-PARTY.md](./THIRD-PARTY.md)               | 录像数据格式参考、可选 FFprobe 来源、应用依赖说明 |
| [ARTWORK-NOTICES.md](./ARTWORK-NOTICES.md)       | 素材与来源、商标及使用说明                             |
| [EMAIL-EXPORT-NOTES.md](./EMAIL-EXPORT-NOTES.md) | 0.2.7 邮件交付版说明                                   |
| [src/schema.sql](./src/schema.sql)               | SQLite 表定义                                          |

MyMoment 是独立的本地录像管理工具，与腾讯、Riot Games、WeGame、WonderfulUI 无隶属关系。图像、角色、地图、游戏名称及商标归 Riot Games 或适用权利人所有。使用或分享前请查阅相关说明；本仓库的代码可见性并不授权再分发游戏美术或商标。

[![][back-to-top]](#readme-top)

<a id="contributing"></a>

## 🤝 参与贡献

无论使用反馈、Bug 还是新想法，都欢迎到 [GitHub Issues](https://github.com/youareanimal/MyMoment/issues) 提出。提交前请确认构建与测试通过。

---

<p align="center">
  <sub>MyMoment · 把每一场对局留在这里。</sub>
</p>

[back-to-top]: https://img.shields.io/badge/-BACK_TO_TOP-151515?style=flat-square
