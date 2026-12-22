import {createPortal} from "react-dom";
import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {CheckCheck,AlertTriangle,LoaderCircle,RefreshCw,Eye} from "lucide-react";
import {Button} from "./components";
import {call} from "./model";
import {filesLine,indexLine,syncBadge,phaseNames,type SyncAttempt} from "./sync-status-model";
import "./sync-status.css";
function useStream(text:string){
 const [shown,set]=useState(text);
 useEffect(()=>{const chars=Array.from(text);if(!chars.length||matchMedia("(prefers-reduced-motion: reduce)").matches){set(text);return;}
   let n=0;set("");const t=setInterval(()=>{n=Math.min(chars.length,n+Math.max(1,Math.ceil(chars.length/42)));set(chars.slice(0,n).join(""));if(n===chars.length)clearInterval(t)},23);
   return()=>clearInterval(t);},[text]);return shown;
}
export function SyncControl({attempt,lastGood,busy,run,desktop}:{attempt?:SyncAttempt;lastGood?:SyncAttempt;busy:string;run:()=>void;desktop:boolean}){
 const anchor=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
 const [hover,show]=useState(false),[phase,setPhase]=useState(0);
 const running=attempt?.state==="running";
 useEffect(()=>{if(!running||!desktop){setPhase(0);return;}let alive=true,t=0;
   const tick=async()=>{try{const p=await call<number>("scan_status");if(alive&&Number.isInteger(p)&&p>=0&&p<phaseNames.length)setPhase(p);}
    catch{/* Old build or about to close. */}finally{if(alive)t=window.setTimeout(tick,260);}};void tick();
    return()=>{alive=false;clearTimeout(t);};},[running,desktop,attempt?.at]);
 useLayoutEffect(()=>{const e=anchor.current,p=panel.current;if(!hover||!p||!e)return; const place=()=>{const r=e.getBoundingClientRect();
    p.style.left=Math.max(5, Math.min(innerWidth-p.offsetWidth-5,r.left-12))+"px";p.style.top=r.bottom+6+"px";};place();
    window.addEventListener("resize",place);return()=>window.removeEventListener("resize",place)},[hover,attempt,phase]);
 const state=attempt?.state, short=attempt?syncBadge[attempt.state]:"", Icon=state==="running"?LoaderCircle:state==="failed"||state==="partial"?AlertTriangle:state==="preview"?Eye:CheckCheck;
 const text=!attempt?"":running?(desktop?phaseNames[phase]:"正在读取预览索引"):state==="failed"?(attempt.reason||"扫描失败"):state==="preview"?"仅重新读取了预览录像库":attempt.report?filesLine(attempt.report):"";
 const streamed=useStream(text);
 const tip=hover&&createPortal(<div ref={panel} role="tooltip" id="mm-sync-details" className="mmSyncPanel">
   <b>{busy&&!running?busy:short||"刷新录像库"}</b>{text&&<span>{text}</span>}
   {attempt?.report&&<>{[["英雄联盟",attempt.report.lol_index],["无畏契约",attempt.report.val_index]] .map(([name,c])=>{
     const v=typeof c==="object"?c:undefined;return <div key={String(name)}>{indexLine(String(name),v)}{v?.reasons?.map(s=><small key={s}>{s}</small>)}</div>})}
     {attempt.report.pending>0&&<small>{attempt.report.pending} 个录像文件待处理</small>}
     {attempt.report.unreadable>0&&<small>{attempt.report.unreadable} 个录像文件不可读</small>}</>}
   {attempt&&!running&&<small>本次检查：{new Date(attempt.at).toLocaleTimeString()}</small>}
   {lastGood&&lastGood!==attempt&&<small>上次完整同步：{new Date(lastGood.at).toLocaleTimeString()}</small>}</div>,document.body);
 return <><span className="sync" data-sync-badge={state} aria-hidden="true">{busy&&!running?<><LoaderCircle className="spin"/>{busy}</>:attempt?<><Icon className={running?"spin":""}/>{short}</>:null}</span>
   <Button ref={anchor} variant="icon" aria-label="刷新录像库" aria-describedby={hover?"mm-sync-details":undefined} disabled={!!busy}
     onFocus={()=>show(true)} onBlur={()=>show(false)} onPointerEnter={()=>show(true)} onPointerLeave={()=>show(false)}
     onKeyDown={e=>{if(e.key==="Escape")show(false)}} onClick={run}><RefreshCw className={busy?"spin":""}/></Button>
   <span className="mmSyncStream" aria-hidden="true" onPointerEnter={()=>show(true)} onPointerLeave={()=>show(false)}>{streamed}</span>
   <span className="mmSyncReader" role="status" aria-live="polite">{short}{text?" · "+text:""}</span>{tip}</>;
}
