// Presentation only: keep match identity and source data separate from labels.
// Choose the mainland label among the locale aliases of the SAME catalog asset.
import val from "./val-art.json" with {type:"json"};
import maps from "./valorant-map-online.json" with {type:"json"};
import type { Library, Video } from "./model";
const national = "星礈 铁臂 炼狱 尚勃勒 暮蝶 零 钢锁 黑梦 盖可 海神 遐思 壹决 捷风 KAY/O 奇乐 迷核 霓虹 幽影 不死鸟 雷兹 蕾娜 贤者 斯凯 猎枭 钛狐 禁灭 蝰蛇 维斯 幻棱 夜露".split(" ");
const portraits: Record<string,string> = val.portrait;
const key = (s:string) => s.trim().toLowerCase();
const byArt = new Map(national.filter(label=>portraits[label]).map(label=>[portraits[label],label]));
const agents = new Map(Object.entries(portraits).map(([alias,art])=>[key(alias), byArt.get(art)]));
const mapNames = new Map<string,string>();
for (const {aliases} of Object.values(maps.maps)){
  // The map catalog stores EN, zh-CN, zh-TW, then native asset aliases.
  const cn=aliases[1];
  if (!cn || !/\p{Script=Han}/u.test(cn)) continue;
  for(const alias of aliases) mapNames.set(key(alias),cn);
}
export function nationalValEvidence(v:Video):Video {
  if(v.game!=="val"||!v.valorantSources)return v;
  const labels = {...v};
  if(v.valorantSources.hero && v.hero) labels.hero=agents.get(key(v.hero)) ?? v.hero;
  if(v.valorantSources.map && v.map) labels.map=mapNames.get(key(v.map)) ?? v.map;
  if(v.valorantSources.mode && v.mode?.toLowerCase()==="competitive")labels.mode="竞技模式";
  return labels;
}
export const localizedLibrary=(library:Library):Library=>({...library,items:library.items.map(nationalValEvidence)});
