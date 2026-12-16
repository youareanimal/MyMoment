# MyMoment · 组件来源

## 录像数据格式

参考 [WonderfulUI 的 ACLOS 格式说明](https://github.com/WizisCool/WonderfulUI/blob/e6925a083598b1faecce6478a02357d89cf5be01/docs/ACLOS_FORMAT.md) 和[架构说明](https://github.com/WizisCool/WonderfulUI/blob/e6925a083598b1faecce6478a02357d89cf5be01/docs/ARCHITECTURE.md)。对应上游项目使用 [GPL-3.0-or-later](https://github.com/WizisCool/WonderfulUI/blob/e6925a083598b1faecce6478a02357d89cf5be01/LICENSE)。本项目按公开格式和本机只读验证结果独立实现，无上游源码、资源或构建产物随包分发。

## FFmpeg 与 FFprobe

- [FFmpeg 官网下载页](https://ffmpeg.org/download.html) 列出了 [BtbN Windows builds](https://github.com/BtbN/FFmpeg-Builds/releases)。
- 交付使用独立进程运行的 LGPL shared 版本，版本字符串为 n9.1-34-g0cad0744d7-20261214。来源压缩包为 ffmpeg-n9.1-latest-win64-lgpl-shared-9.1.zip。
- 下载时与上游发布的 SHA-256 核对通过。摘要为 98c78677f98c0088b0d777793841aeb3776ae1d0f8b38cb0459333a8b85ed24f。latest 链接会更新，请核对版本和摘要。
- [对应 FFmpeg 源码](https://github.com/FFmpeg/FFmpeg/tree/0cad0744d7) · [构建工程](https://github.com/BtbN/FFmpeg-Builds) · [LGPL v3](https://www.gnu.org/licenses/lgpl-3.0.html) · [GPL v3](https://www.gnu.org/licenses/gpl-3.0.html)。原包许可证随附在 tools/LICENSE.txt。未修改这些可执行文件和共享库。FFmpeg 和 FFprobe 可单独替换，构建参数可用 tools/ffmpeg.exe -buildconf 查看。

## 应用依赖

Rust 与 npm 的版本由 Cargo.lock、package-lock.json 固定。随桌面包附带 THIRD-PARTY-NOTICES.txt。WebView2 使用系统运行时。此版本供本机使用，未发布到软件商店或对外托管。公开再分发前需单独审查所有组件的许可和对应源码交付要求。

MyMoment 是独立的本地录像管理工具，与腾讯、Riot Games、WeGame、WonderfulUI 无隶属关系。
## 0.2.0 补充说明

英雄联盟主库的外层编码借鉴同系列录像格式，内部对局数组、锚点、历史事件数据及胜负映射来自本机录像样本的独立验证。iCreate 录制日志格式对照 [aramgg_client 中的日志格式说明](https://github.com/valkia/aramgg_client/blob/master/docs/AUGMENT_API_CAPTURE.md)，只取所需的录制参数，未引用其代码。目录联接通过 [junction](https://crates.io/crates/junction/1.4.2) 操作，参见 [Microsoft Windows 目录联接说明](https://learn.microsoft.com/windows/win32/fileio/hard-links-and-junctions)。
