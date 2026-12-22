import {invoke} from "@tauri-apps/api/core";
import {useEffect,useId,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {artworkRequest,artworkRequestId,parseArtworkStatus,transferDetails,type ArtworkStatus,type ArtworkRequest} from "./artwork-status";
import "./artwork-status-hint.css";
import "./artwork-inspection.css";
const desktop=()=> "__TAURI_INTERNALS__" in window;
type Watch={request:ArtworkRequest; clients:Set<(s:ArtworkStatus)=>void>};
const watches=new Map<string,Watch>();
let timer:number|undefined, busy=false, offset=0, version=0;
function tick(){
  if(timer!==undefined||busy||!watches.size)return;
  timer=window.setTimeout(async()=>{
    timer=undefined;busy=true;
    const all=[...watches.values()];
    if(!all.length){offset=0;busy=false;return;}
    const start=offset%all.length;
    const batch=all.slice(start,start+8);offset=start+batch.length;
    try {
      const rows=await invoke<unknown>("artwork_status",{requests:batch.map(w=>w.request)});
      if(Array.isArray(rows))for(const raw of rows){const s=parseArtworkStatus(raw);if(s)watches.get(artworkRequestId(s))?.clients.forEach(fn=>fn(s));}
    }catch{/* IPC is optional in previews. */}finally{busy=false;tick();}
  },250);
}
function useSnapshot(url: string|undefined, enabled:boolean) {
  const [snapshot,setSnapshot]=useState<ArtworkStatus>();
  const request=url?artworkRequest(url):undefined;
  const key=request?artworkRequestId(request):undefined;
  useEffect(()=>{
    if(!request||!key||!enabled||!desktop())return;
    const watch=watches.get(key)??{request,clients:new Set<(s:ArtworkStatus)=>void>()};
    const cb=(s:ArtworkStatus)=>setSnapshot(old=>old&&artworkRequestId(old)===key&&old.revision>=s.revision?old:s);
    watch.clients.add(cb);watches.set(key,watch);tick();
    return()=>{
      watch.clients.delete(cb);
      if(!watch.clients.size)watches.delete(key);
      if(!watches.size) {
        offset=0;
        if(timer!==undefined)window.clearTimeout(timer);
        timer=undefined;
      }
    };
  },[key,enabled]);
  return snapshot&&artworkRequestId(snapshot)===key?snapshot:undefined;
}
let io:IntersectionObserver|undefined;
const elements=new Map<Element,(visible:boolean)=>void>();
function observe(node:Element,cb:(visible:boolean)=>void){
  io??=new IntersectionObserver(entries=>entries.forEach(e=>elements.get(e.target)?.(e.isIntersecting&&e.boundingClientRect.width>0&&e.boundingClientRect.height>0)));
  elements.set(node,cb);io.observe(node);
  return()=>{elements.delete(node);io?.unobserve(node);};
}
export function useArtReload(){
  const [result,setResult]=useState<{input:string;url:string}>();
  const [attempt,setAttempt]=useState<{input:string;url:string;error?:boolean}>();
  const inFlight=useRef(false), mounted=useRef(false), image=useRef<HTMLImageElement | undefined>(undefined);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;if(image.current){image.current.onload=image.current.onerror=null;image.current.removeAttribute("src");}};},[]);
  const reload=async(input:string)=>{
    const request=artworkRequest(input);if(!request||inFlight.current||!desktop())return;
    version=Math.max(Date.now(),version+1);const fresh={...request,version};
    const url=`http://moment.localhost/art/${fresh.key}?v=${fresh.version}${fresh.localOnly?"&local=1":"&reload=1"}`;
    inFlight.current=true;setAttempt({input,url});
    const fail=()=>{inFlight.current=false;if(mounted.current)setAttempt({input,url,error:true});};
    try{
      if(!fresh.localOnly&&!await invoke<boolean>("artwork_reload",{request:fresh}))return fail();
      if(!mounted.current){inFlight.current=false;return;}
      const preload=image.current=new Image();
      preload.onerror=fail;
      preload.onload=async()=>{
        try {await preload.decode();}catch{return fail();}
        inFlight.current=false;if(mounted.current)setResult({input,url});
      };
      preload.src=url;
    }catch{fail();}
  };
  return {result,attempt,reload};
}
export function ArtworkInspection({label,source,shown,loader,selector="img",className="",banner=false,external=false,alternate}:{
  label:string; source?:string; shown?:string; loader:ReturnType<typeof useArtReload>; selector?:string;
  className?:string; banner?:boolean; external?:boolean;
  alternate?:{source:string;fallback?:string;loader:ReturnType<typeof useArtReload>};
}){
  const ref=useRef<HTMLSpanElement>(null), button=useRef<HTMLButtonElement>(null), panel=useRef<HTMLDivElement>(null);
  const id=useId();const [open,setOpen]=useState(false),[visible,setVisible]=useState(false);
  const [image,setImage]=useState<{url:string;ready:boolean}>();
  const [position,setPosition]=useState({left:0,top:0});
  const hideTimer=useRef<number|undefined>(undefined);
  const attempt=loader.attempt?.input===source?loader.attempt:undefined;
  const retrying=!!attempt&&!attempt.error&&loader.result?.url!==attempt.url;
  const pending=retrying||!!shown&&image?.url!==shown;
  const altAttempt=alternate?.loader.attempt?.input===alternate?.source?alternate?.loader.attempt:undefined;
  const altBusy=!!altAttempt&&!altAttempt.error&&alternate?.loader.result?.url!==altAttempt.url;
  const watched=attempt?.url||shown||source;
  const request=watched?artworkRequest(watched):undefined;
  const snapshot=useSnapshot(watched,visible&&(open||pending));
  const altSnapshot=useSnapshot(altAttempt?.url||alternate?.source,visible&&(open||altBusy));
  const fallbackSnapshot=useSnapshot(alternate?.fallback,visible&&open);
  const ready=shown&&image?.url===shown&&image.ready;
  const closeLater=()=>{clearTimeout(hideTimer.current);hideTimer.current=window.setTimeout(()=>{
    const active=document.activeElement, anchor=button.current??ref.current?.closest("button");
    if(!panel.current?.contains(active)&&!(active===anchor&&anchor?.matches(":focus-visible")))setOpen(false);
  },240);};
  const show=()=>{clearTimeout(hideTimer.current);const r=ref.current?.getBoundingClientRect();if(!r)return;
    setPosition({left:Math.max(8,Math.min(r.left,innerWidth-290)),top:Math.max(8,Math.min(r.bottom,innerHeight-180))});setOpen(true);};
  useEffect(()=>ref.current?observe(ref.current,setVisible):undefined,[]);
  useEffect(()=>{
    const p=ref.current?.parentElement;if(!p||!shown)return;
    const check=(img:HTMLImageElement)=>{if(img.getAttribute("src")===shown&&img.complete)setImage({url:shown,ready:img.naturalWidth>0});};
    p.querySelectorAll<HTMLImageElement>(selector).forEach(check);
    const event=(e:Event)=>{if(e.target instanceof HTMLImageElement&&e.target.matches(selector))check(e.target);};
    p.addEventListener("load",event,true);p.addEventListener("error",event,true);
    return()=>{p.removeEventListener("load",event,true);p.removeEventListener("error",event,true);};
  },[shown,selector]);
  useEffect(()=>{
    const el=ref.current;const anchor=banner?el?.closest(".stripe"):el?.parentElement;
    if(!anchor||!el||!visible)return;
    let inside=false;
    const move=(e:Event)=>{if(!(e instanceof PointerEvent)||e.pointerType==="touch")return;
      const b=el.getBoundingClientRect();const hit=e.clientX>=b.left&&e.clientX<=b.right&&e.clientY>=b.top&&e.clientY<=b.bottom;
      if(inside!==hit){inside=hit;if(hit)show();else closeLater();}};
    const leave=()=>{inside=false;closeLater();};
    const outer=external?el.closest("button"):null;
    const access=(e:KeyboardEvent)=>{if(e.altKey&&e.key==="ArrowDown"){e.preventDefault();show();requestAnimationFrame(()=>panel.current?.querySelector<HTMLElement>("button")?.focus());}};
    anchor.addEventListener("pointermove",move);anchor.addEventListener("pointerleave",leave);
    const keyboardFocus=()=>{if(outer?.matches(":focus-visible"))show();};
    outer?.addEventListener("focus",keyboardFocus);outer?.addEventListener("blur",closeLater);outer?.addEventListener("keydown",access);
    return()=>{clearTimeout(hideTimer.current);anchor.removeEventListener("pointermove",move);anchor.removeEventListener("pointerleave",leave);outer?.removeEventListener("focus",keyboardFocus);outer?.removeEventListener("blur",closeLater);outer?.removeEventListener("keydown",access);};
  },[banner,visible,external]);
  useEffect(()=>{
    if(!open)return;
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!document.querySelector(".mmContextMenu")){
      if(panel.current?.contains(document.activeElement))(button.current??ref.current?.closest("button"))?.focus();
      setOpen(false);e.stopImmediatePropagation();
    }};
    window.addEventListener("keydown",escape,true);
    window.addEventListener("scroll",closeLater,true);
    window.addEventListener("resize",closeLater);
    return()=>{window.removeEventListener("keydown",escape,true);window.removeEventListener("scroll",closeLater,true);window.removeEventListener("resize",closeLater);};
  },[open]);
  const detail=transferDetails(snapshot,!!ready&&!retrying&&!attempt?.error);
  const altDetail=transferDetails(altSnapshot,false);
  const fallbackDetail=transferDetails(fallbackSnapshot,false);
  const percentage=altBusy?altDetail.percent:detail.percent;
  return <span ref={ref} className={"mmArtInspection "+className}>
    {(pending||altBusy)&&<svg viewBox="0 0 32 32" className="mmArtRing" data-known={percentage!==undefined||undefined}
      role="progressbar" aria-label={label+"加载进度"} aria-valuenow={percentage} fill="none">
      <circle cx="16" cy="16" r="13" stroke="currentColor" opacity=".24" strokeWidth="2.8"/>
      <circle cx="16" cy="16" r="13" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" pathLength="100"
        strokeDasharray={(percentage??24)+" 100"} transform="rotate(-90 16 16)"/>
    </svg>}
    {!external&&source&&<button type="button" ref={button} className="mmArtTrigger" aria-label={label+"加载详情"} aria-expanded={open&&visible}
      onFocus={show} onBlur={closeLater} onClick={e=>{e.stopPropagation();show();requestAnimationFrame(()=>panel.current?.querySelector<HTMLElement>("button")?.focus());}}>i</button>}
    {visible&&open&&createPortal(<div ref={panel} id={id} className="artworkStatusHint mmArtPanel" role="group"
      style={position} aria-label={label+"加载详情"} onPointerEnter={()=>clearTimeout(hideTimer.current)} onPointerLeave={closeLater} onBlur={closeLater} onClick={e=>e.stopPropagation()}>
      <div className="mmMenuKicker">素材详情</div>
      <strong>{attempt?.error?"未能重新加载":pending?label+" · "+detail.phase:ready?label+" · 已显示":label+"未能加载"}</strong>
      {detail.lines.map(line=><span key={line}>{line}</span>)}
      {alternate&&<>
        <strong>{altAttempt?.error?"未能重新加载英雄海报":altBusy?"英雄海报 · "+altDetail.phase:
          altSnapshot?.phase==="failed"?"原英雄海报未能加载":"原英雄海报"}</strong>
        {altDetail.lines.map(line=><span key={line}>{line}</span>)}
      </>}
      {fallbackSnapshot?.phase==="failed"&&<>
        <strong>默认英雄海报未能加载</strong>
        {fallbackDetail.lines.map(line=><span key={line}>{line}</span>)}
      </>}
      {(attempt?.error||altAttempt?.error)&&ready&&<span>继续显示原图</span>}
      {alternate&&artworkRequest(alternate.source)&&desktop()&&<button type="button" aria-disabled={altBusy||undefined}
        onClick={()=>{if(!altBusy)void alternate.loader.reload(alternate.source);}}>{altBusy?"正在重载英雄海报…":"重新加载英雄海报"}</button>}
      {source&&artworkRequest(source)&&desktop()&&<button type="button" aria-disabled={retrying||undefined}
        onClick={()=>{if(!retrying)void loader.reload(source);}}>{retrying?"正在重载…":request?.localOnly?"重新读取本地缓存":"重新加载"}</button>}
    </div>,document.body)}
  </span>;
}
