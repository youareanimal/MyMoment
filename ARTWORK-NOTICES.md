# MyMoment v0.2.7：素材与来源

这份压缩包以公开版 v0.2.7 的项目源码为基础，另含 220 个本机已有、在本机素材版中使用的图片，以及两份素材索引。它不含已编译应用程序、录像、个人数据库、本机配置或 Git 历史。

- 英雄联盟头像与地图：`public/game-art/lol/`。官方数据与素材资料见 [Riot Games Developer Portal · Data Dragon](https://developer.riotgames.com/docs/lol#data-dragon)。
- 无畏契约特工与地图：`public/game-art/val/`。官方资料见 [VALORANT 特工](https://playvalorant.com/en-us/agents/) 和 [VALORANT 地图](https://playvalorant.com/en-us/maps/)。
- 游戏图标：`public/game-art/icons/`。每张图的位置及对应名称可在 `ui/lol-art.json`、`ui/val-art.json` 查阅。图片直接取自既有本机素材，以上链接是官方资料入口，不表示已逐图验证下载网址或取得额外许可。

图像、角色、地图、游戏名称及商标归 Riot Games 或适用权利人所有。MyMoment 是独立工具，不代表 Riot Games、腾讯或 WeGame。此包的代码许可或公开仓库可见性并不授权再分发其中的游戏美术或商标；使用或分享前请查阅 [Riot Games 的相关政策](https://www.riotgames.com/en/legal)。第三方代码及可选工具的来源见 `THIRD-PARTY.md`。

独立的公开纯源码项目：[MyMoment-source](https://github.com/youareanimal/MyMoment-source/tree/v0.2.7)。

## 公开便携版的运行时素材

公开便携包仅附两张主题底图，不打包英雄头像、横版原画、特工立绘或游戏地图图。桌面程序在界面需要这些素材时优先读取本地缓存，缺少时向以下公开资源发起后台请求：

- 英雄联盟：[Riot Data Dragon](https://developer.riotgames.com/docs/lol#data-dragon)，使用公开英雄 ID、地图 ID 和素材版本。
- 无畏契约：[Riot 公共素材目录](https://developer.riotgames.com/docs/valorant#public-content-catalog)。目前使用官方文档所链接的 08.09 目录，按图下载对应的 ZIP 字节区段，不下载整包；只索引该版本提供的图片。`scripts/index-valorant-art.py` 用来在发布前更新索引。

发出的请求不含游戏账号、录像信息或本地文件路径。下载成功的图片仅缓存在本机。没有资源、网络失败或者启用了仅本地模式且没有缓存时，保持占位显示。缓存和用户提供的素材不会进入公开发行包。


### 无畏契约对局模式徽标

胜负和模式两行文字共同左侧的徽标是游戏纹理，不是地图徽标、特工图或段位图。公开便携包只带模式标识和路径，不包含徽标图片。国服官网[资料库](https://val.qq.com/game-data.html)目前公开索引主要是英雄、武器和地图；未核实到这些模式徽标的腾讯直链，因此采用 CommunityDragon 的[模式纹理](https://explore.communitydragon.org/val/latest/shootergame/content/ui/shared/icons/modes/)和[扩展模式纹理](https://explore.communitydragon.org/val/latest/shootergame/content/ui/textures/icons/gamemodes/)，沿用 VAL 本地缓存和仅缓存选项。

模式/队列名称和图标用中文[游戏模式表](https://valorant-api.com/v1/gamemodes?language=zh-CN)及[队列表](https://valorant-api.com/v1/gamemodes/queues?language=zh-CN)交叉核对。这些是第三方整理的客户端资源，并非腾讯官方 CDN。普通队列与标准爆破规则可以共用同一张纹理，但只有命中普通队列身份才显示“普通模式”，单凭标准规则不会推断队列；靶场条目的 displayIcon 与 `ui_icon_modes_bot.png` 的轮廓一致。没有匹配项时只显示原模式名，未从地图名或特工占位名推测模式。

### 英雄联盟录像地图可选图片

设置中的四种地图选图使用 [Data Dragon](https://developer.riotgames.com/docs/lol#data-dragon)、[CommunityDragon 客户端地图素材](https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/)与 Riot 官方新闻图（cmsassets.rgpub.io）的固定地址。此类原图未核实到同款腾讯 CDN 链接；沿用原 512 MiB 缓存预算和仅本地选项。不会因泛称“大乱斗”或 map12 而猜测具体图片，也不打包原图。
