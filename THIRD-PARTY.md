# MyMoment · 组件来源

## 录像数据格式

参考 [WonderfulUI 的 ACLOS 格式说明](https://github.com/WizisCool/WonderfulUI/blob/e6925a083598b1faecce6478a02357d89cf5be01/docs/ACLOS_FORMAT.md) 和[架构说明](https://github.com/WizisCool/WonderfulUI/blob/e6925a083598b1faecce6478a02357d89cf5be01/docs/ARCHITECTURE.md)。对应上游项目使用 [GPL-3.0-or-later](https://github.com/WizisCool/WonderfulUI/blob/e6925a083598b1faecce6478a02357d89cf5be01/LICENSE)。本项目按公开格式和本机只读验证结果独立实现，无上游源码、资源或构建产物随包分发。

## 可选媒体探测工具（FFprobe）

Windows 便携发布包不包含 FFmpeg、FFprobe 或其共享库。录像封面使用 Windows 自带的 [MediaComposition](https://learn.microsoft.com/uwp/api/windows.media.editing.mediacomposition.getthumbnailasync) 取帧，不会搜索 PATH 或调用游戏中的媒体工具。

手动导入 WebM 时，可从 [FFmpeg 官方下载页](https://ffmpeg.org/download.html) 列出的 Windows 构建获取 FFprobe，将 `ffprobe.exe` 及该构建所需的共享库置于程序旁的 `tools` 目录。请遵循所选构建的许可证与校验说明；[FFmpeg 许可说明](https://ffmpeg.org/legal.html)。

## 应用依赖

Rust 与 npm 的版本由 Cargo.lock、package-lock.json 固定。随桌面包附带 THIRD-PARTY-NOTICES.txt。WebView2 使用系统运行时。此版本供本机使用，未发布到软件商店或对外托管。公开再分发前需单独审查所有组件的许可和对应源码交付要求。

MyMoment 是独立的本地录像管理工具，与腾讯、Riot Games、WeGame、WonderfulUI 无隶属关系。
## 0.2.0 补充说明

英雄联盟主库的外层编码借鉴同系列录像格式，内部对局数组、锚点、历史事件数据及胜负映射来自本机录像样本的独立验证。iCreate 录制日志格式对照 [aramgg_client 中的日志格式说明](https://github.com/valkia/aramgg_client/blob/master/docs/AUGMENT_API_CAPTURE.md)，只取所需的录制参数，未引用其代码。目录联接通过 [junction](https://crates.io/crates/junction/1.4.2) 操作，参见 [Microsoft Windows 目录联接说明](https://learn.microsoft.com/windows/win32/fileio/hard-links-and-junctions)。

## Optional MP4 recovery component (not bundled)
- untrunc (GPL-2.0-or-later): https://github.com/anthwlock/untrunc
- Source for the checked build: https://github.com/anthwlock/untrunc/tree/d286625fb51bf67b7f8536ce7d0340455d3b208b
- MyMoment does not redistribute or link against this component. Only after the user explicitly elects to repair damaged video does MyMoment fetch the upstream Windows x64 package, verify the pinned package length and SHA-256, cache it locally and invoke its CLI in a separate process on temporary copies. It can be removed in Settings → Additional components. The package remains unmodified and can be reused offline. The upstream project describes its bundled FFmpeg and other dependencies.
