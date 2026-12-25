// Information only: public release artwork routes are implemented in src/artwork.rs.
// Keep these labels aligned with the actual resolver rather than offering source overrides.
import "./artwork-sources.css";

const sources = [
  {
    game: "英雄联盟",
    rows: [
      ["英雄 / 皮肤海报", "腾讯国服 Center IMG → CommunityDragon（PBE → 正式版本）", "炫彩匹配父皮肤；失败时使用原皮或头像"],
      ["英雄头像", "腾讯国服 CDN → Riot Data Dragon", "窗口收窄时的头像也使用此顺序"],
      ["地图缩略图", "Riot Data Dragon", "召唤师峡谷、嚎哭深渊模式徽标来自 CommunityDragon"],
      ["可选地图图片", "所选图片对应的 Data Dragon / CommunityDragon / Riot 官方素材", "未核实到同款腾讯 CDN；选图失败仅回退到同地图的备用图片"],
    ],
  },
  {
    game: "无畏契约",
    rows: [
      ["特工海报", "腾讯国服 CDN → CommunityDragon → Riot 官方目录 / 页面", "默认特工大图"],
      ["普通特工头像", "腾讯国服 CDN → Riot 官方内容目录", "窄窗口头像优先走国内源"],
      ["地图封面", "腾讯国服 CDN → CommunityDragon → Riot 官方目录 / 页面", "使用已识别地图对应的素材"],
      ["特殊模式头像 / 徽标", "CommunityDragon", "包括异变轮战、靶场等原客户端素材"],
    ],
  },
  {
    game: "通用",
    rows: [
      ["游戏切换 Logo", "Riot 官方网站素材", "英雄联盟 L 与无畏契约 V 标识"],
      ["应用 Logo / 内置背景图", "本软件安装包", "不依赖联网下载"],
    ],
  },
] as const;

export function ArtworkSources() {
  return (
    <>
      <section aria-label="素材来源">
        <h2>素材来源</h2>
        <p>优先使用已下载的本地缓存。两款游戏各 512 MiB 缓存上限；以下为没有缓存时的联网优先级。</p>
        {sources.map(({game, rows}) => (
          <div key={game} className="mm-artSourceGroup">
            <h3>{game}</h3>
            <table className="mm-artSourceTable">
              <thead><tr><th scope="col">素材类型</th><th scope="col">网络优先级 · 主源 → 备用源</th></tr></thead>
              <tbody>{rows.map(([label, order, note]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td><div>{order}</div><small>{note}</small></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ))}
      </section>
      <section aria-label="公共素材服务">
        <h2>公共素材服务</h2>
        <div className="settingRow"><span className="flex-1">腾讯国服 CDN</span><small>game.gtimg.cn</small></div>
        <div className="settingRow"><span className="flex-1">Riot Data Dragon</span><small>ddragon.leagueoflegends.com</small></div>
        <div className="settingRow"><span className="flex-1">Riot 官方素材</span><small>cmsassets.rgpub.io · valorant.dyn.riotcdn.net</small></div>
        <div className="settingRow"><span className="flex-1">CommunityDragon（社区镜像）</span><small>raw.communitydragon.org · explore.communitydragon.org</small></div>
        <p>素材来源仅用于说明。实际下载可能因缺失、网络错误或缓存命中而不同；加载失败或降级时可悬浮查看详情。</p>
      </section>
    </>
  );
}
