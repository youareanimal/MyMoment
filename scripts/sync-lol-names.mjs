// Refresh the bundled Chinese names intentionally: node scripts/sync-lol-names.mjs
// Optional official data file for an offline build: node scripts/sync-lol-names.mjs champion.json
import {readFile,writeFile} from "node:fs/promises";
const version="16.24.1";
const source="https://ddragon.leagueoflegends.com/cdn/"+version+"/data/zh_CN/champion.json";
const response = process.argv[2] ? await readFile(process.argv[2],"utf8") : await fetch(source,{signal:AbortSignal.timeout(20000)}).then(r=>{
 if(!r.ok) throw Error("Riot Data Dragon request failed: "+r.status);
 return r.text();
});
const d=JSON.parse(response);
if(d.type!=="champion" || d.version!==version || Object.keys(d.data??{}).length<170) throw Error("Unexpected Riot champion catalog.");
// zh_CN uses name for the Chinese epithet and title for the character's proper name.
if(d.data.Syndra.title!=="辛德拉" || d.data.Yasuo.title!=="亚索" || d.data.Ahri.title!=="阿狸") throw Error("zh_CN Data Dragon field convention changed.");
const champions=Object.fromEntries(Object.entries(d.data).map(([id,entry])=>{
 const epithet = typeof entry.name === "string" ? entry.name.trim() : "";
 const proper = typeof entry.title === "string" ? entry.title.trim() : "";
 if(id!==entry.id || !/^[A-Za-z0-9]+$/.test(id) || !/^\d+$/.test(entry.key) || !/\p{Script=Han}/u.test(epithet+proper)) throw Error("Malformed champion record: "+id);
 return [id, [entry.key, epithet, proper]];
}).sort(([a],[b])=>a.localeCompare(b,"en")));
await writeFile(new URL("../ui/lol-zh-cn.json",import.meta.url),
 JSON.stringify({version,source,champions},null,2)+"\n");
