// Read the same documented, local r3d text logs as the native app.
// This Node adapter is only for the no-build, read-only Web preview.
import { readFileSync, closeSync, openSync, readSync, lstatSync, realpathSync, statSync, readdirSync } from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import { readReconnectSession } from "./recorded-reconnect.mjs";
import { latestLocalRiotIds, parseLocalRiotId } from "./recorded-riot-id.mjs";
const data=JSON.parse(readFileSync(new URL("../ui/lol-client-centered.json",import.meta.url),"utf8"));
const champions=new Map(Object.entries(data).flatMap(([code,id])=>[[code.toLowerCase(),{code,base:Number(id)}],[String(Number(id)/1000),{code,base:Number(id)}]]));
const CAP=192*1024, MAX=4096;
const uuid=s=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s)?s.toLowerCase():s;
const match=s=>typeof s==="string"&&/^\d{5,18}$/.test(s)?s.replace(/^0+/,""):"";
const k=(a,g)=>JSON.stringify([uuid(a),g]);
export function parseSkinLog(text){
 let id="",local;
 for(const line of text.split("\n")){
  if(line.length>16384)continue;
  const tag=line.split("|",3)[2]?.trim();
  if(tag==="ROST"&&line.includes("CONNECTION READY")&&line.includes("**LOCAL**")){
   const champ=champions.get(line.match(/\bChampion\(([a-z0-9_]{1,40})\)/i)?.[1]?.toLowerCase());
   const n=line.match(/\bSkinID\((\d{1,7})\)/)?.[1],a=line.match(/\bPUUID\(([a-zA-Z0-9_-]{8,128})\)/)?.[1];
   if(!champ||!a||n===undefined)return;
   const raw=Number(n),skinId=raw<1000?champ.base+raw:raw;
   if(skinId<champ.base||skinId>=champ.base+1000)return;
   const value={account:uuid(a),code:champ.code,heroId:champ.base/1000,skinId};
   if(local&&(local.account!==value.account||local.skinId!==value.skinId))return;
   local=value;
  } else if(["CFG","GSD","CONN","GameStartData"].includes(tag)){
   for(const m of line.matchAll(/\bGameID[=(](\d{5,18})(?:[^\d]|$)/g)){
    const gid=match(m[1]);if(!gid||id&&id!==gid)return;id=gid;
   }
  }
 }
 if(id&&local)return {...local,game:id};
}
function regular(p,dir){
 try{const st=lstatSync(p);return (dir?st.isDirectory():st.isFile())&&!st.isSymbolicLink()&&realpathSync.native(p).toLowerCase()===path.resolve(p).toLowerCase()}catch{return false}
}
export function logRoots(){
 const roots=new Set();if(process.env.MYMOMENT_LOL_LOG_DIR)roots.add(process.env.MYMOMENT_LOL_LOG_DIR);
 if(process.platform==="win32"){
  const installs=[];const script="[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='SilentlyContinue'; foreach($h in 'LocalMachine','CurrentUser'){foreach($v in 'Registry32','Registry64'){$base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]$h,[Microsoft.Win32.RegistryView]$v);$k=$base.OpenSubKey('SOFTWARE\\Tencent\\LOL');if($k){$k.GetValue('InstallPath');$k.Dispose()};$base.Dispose()}}";
  try {const bin=path.join(process.env.SystemRoot||"C:\\Windows","System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    installs.push(...execFileSync(bin,["-NoProfile","-NonInteractive","-Command",script],{encoding:"utf8",timeout:3500,windowsHide:true,stdio:["ignore","pipe","ignore"],maxBuffer:16384}).split(/\r?\n/).map(s=>s.trim()).filter(Boolean));
  }catch{}
  if(process.env.SystemDrive)installs.push(path.join(process.env.SystemDrive+"\\","Riot Games","League of Legends"));
  for(const p of installs)for(const sub of ["Game/Logs/GameLogs","Logs/GameLogs"])roots.add(path.join(p,sub));
 }
 return [...roots].filter(p=>path.isAbsolute(p)&&regular(p,true));
}
let lastAt=0,index=new Map(),files=new Map(),reconnectSessions=[],riotIdentities=new Map();
export function verifiedSkinFacts(){
 if(lastAt&&Date.now()-lastAt<180000)return index;
 let visited=0;const out=new Map(),next=new Map(),sessions=[],ownNames=[];
 for(const root of logRoots()){
  let dirs=[];try{dirs=readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&/^\d[^/\\]{9,59}$/.test(e.name)).sort((a,b)=>b.name.localeCompare(a.name)).slice(0,MAX)}catch{continue}
  for(const de of dirs){
   if(visited>=MAX)break;
   const sd=path.join(root,de.name);if(!regular(sd,true))continue;
   let entries=[];try{entries=readdirSync(sd,{withFileTypes:true}).slice(0,100)}catch{continue}
   for(const file of entries){
    if(!file.isFile()||!/r3dlog\.txt$/i.test(file.name))continue;
    const p=path.join(sd,file.name);if(!regular(p,false))continue;if(++visited>MAX)break;
    let fd;try{
     const st=statSync(p),mark=st.mtimeMs+":"+st.size;let old=files.get(p);
     if(old?.mark!==mark){fd=openSync(p,"r");const b=Buffer.alloc(Math.min(CAP,st.size));
      const len=readSync(fd,b,0,b.length,0),text=b.subarray(0,len).toString("utf8");
      const session=len===st.size?readReconnectSession(text,de.name,file.name,st.mtimeMs):undefined;
      old={mark,info:parseSkinLog(text),session,riotId:session?parseLocalRiotId(text,session):undefined};}
     next.set(p,old);if(old.session)sessions.push(old.session);if(old.riotId)ownNames.push(old.riotId);const v=old.info;if(v){
      const key=k(v.account,v.game);
      if(!out.has(key))out.set(key,v);else if(out.get(key)?.skinId!==v.skinId||out.get(key)?.code!==v.code)out.set(key,null);
     }
    }catch{}finally{if(fd!==undefined)closeSync(fd)}
   }
  }
 }
 index=out;files=next;reconnectSessions=sessions;riotIdentities=latestLocalRiotIds(ownNames);lastAt=Date.now();return index;
}
export function verifiedReconnectSessions(){
 verifiedSkinFacts();return reconnectSessions;
}
export function verifiedRiotIds(){
 verifiedSkinFacts();return riotIdentities;
}
export function withLogSkins(items,facts=verifiedSkinFacts()){
 return items.map(v=>{
  if(v.game!=="lol"||typeof v.account!=="string"||!match(v.match))return v;
  const f=facts.get(k(v.account,match(v.match)));if(!f)return v;
  if(v.heroEn&&!([f.code.toLowerCase(),String(f.heroId)].includes(String(v.heroEn).toLowerCase())))return v;
  if(v.skinId!=null&&v.skinId!==f.skinId)return v;
  return {...v,heroEn:f.code,skinId:f.skinId};
 });
}
