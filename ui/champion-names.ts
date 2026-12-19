import catalog from "./lol-zh-cn.json";
import aliases from "./lol-art.json";
import {artKey,lolPortraitCode} from "./online-art";

// Only display/search text uses this catalog; the original champion code and
// portrait/splash request keys must stay untouched.
type Champion={code:string,label:string,epithet:string,terms:Set<string>};
const authority = new Map<string,Champion>();
const aliasMap = new Map<string,Champion>();
const ambiguous = new Set<string>();

function remember(value:string,champion:Champion){
  if(!value || ambiguous.has(artKey(value)))return;
  const key=artKey(value), strict=authority.get(key);
  if(strict){if(strict===champion)champion.terms.add(value);return}
  const old=aliasMap.get(key);
  if(old&&old!==champion) {
    aliasMap.delete(key);
    ambiguous.add(key);
    for(const term of old.terms) if(artKey(term)===key) old.terms.delete(term);
    return;
  }
  if(key){aliasMap.set(key,champion);champion.terms.add(value)}
}

for(const [id,[key,epithet,proper]] of Object.entries(catalog.champions)){
  const label=[...new Set([epithet,proper].filter(Boolean))].join(" ");
  const champion:Champion={code:id,label,epithet,terms:new Set([id,key,label])};
  authority.set(artKey(id),champion);authority.set(key,champion);
}
for(const [id,[,epithet,proper]] of Object.entries(catalog.champions)){
  const champion=authority.get(artKey(id))!;
  for(const display of [epithet,proper,champion.label,[proper,epithet].filter(Boolean).join(" ")]) remember(display,champion);
}
for(const [alias,path] of Object.entries(aliases.portrait)){
  const id=lolPortraitCode(path);
  const champion=id&&authority.get(artKey(id));
  if(champion)remember(alias,champion);
}
function lookup(value?:string){
  if(!value)return;
  const key=artKey(value);
  return authority.get(key)??aliasMap.get(key);
}
const resolve=(raw?:string,code?:string)=>lookup(code)??lookup(raw);
export function canonicalChampionCode(raw?:string,code?:string){return resolve(raw,code)?.code;}
export function nationalChampionName(raw?:string,code?:string){
  return resolve(raw,code)?.label || raw || code;
}
export function nationalChampionTitle(raw?:string,code?:string){
  return resolve(raw,code)?.epithet || undefined;
}
export function championSearchTerms(raw?:string,code?:string) {
  return [...(resolve(raw,code)?.terms??[])].join(" ");
}
