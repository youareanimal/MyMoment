import {Button} from "./components";
import {useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent as ReactKey,type PointerEvent as ReactPointer} from "react";
import {GripVertical,X} from "lucide-react";
import type {Game} from "./model";
import {decodePair,encode,defaults,initial,initialMap,initialBackdrop,backdropControlDefaults,backdropRanges,backdropVariables,key,readPair,variables,mapVariables,layoutRange,backdropHorizontalRange,frame,
  backdropPlacementVariables,originPoint,isMoved,textParts,visibilityParts,backdropMode,placementPercent,
  type Layout,type ArtworkLayout,type HeroBackdrop,type PlacementPoint,type TextPart,type VisibilityPart} from "./poster-prefs";
import {applyTextPositions,mountTextPositions} from "./poster-row-positions";
const eventName="mymoment-poster-layout-changed";
type Part="layout"|"mapLayout";
type MovePart="backdrop"|TextPart;
type DragPart=Part|MovePart;
const clamp=(n:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,n));
const textLabels:Record<TextPart,string>={hero:"英雄 / 战绩 / 皮肤",result:"胜负 / 比分 / 模式",time:"时间 / 录像数量",map:"地图名称"};
const positionOf=(p:ArtworkLayout,k:MovePart)=> (k==="backdrop"?p.matchPlacement?.backdrop:p.matchPlacement?.text?.[k])??originPoint;
function withPosition(p:ArtworkLayout,k:MovePart,point:PlacementPoint):ArtworkLayout{
 const placement={...p.matchPlacement};
 if(k==="backdrop"){
  if(isMoved(point))placement.backdrop=point; else delete placement.backdrop;
 }else{
  const text={...placement.text};
  if(isMoved(point))text[k]=point; else delete text[k];
  if(Object.keys(text).length)placement.text=text; else delete placement.text;
 }
 return {...p,matchPlacement:Object.keys(placement).length?placement:undefined};
}
function apply(p:ArtworkLayout){
 const host=document.documentElement;
 const moved=isMoved(p.matchPlacement?.backdrop);
 host.toggleAttribute("data-poster-ambient-moved",moved||p.visibility?.backdrop===true);
 const hidden=visibilityParts.filter(k=>p.visibility?.[k]===false);
 if(hidden.length)host.setAttribute("data-poster-hidden",hidden.join(" ")); else host.removeAttribute("data-poster-hidden");
 host.dataset.posterArtBackdrop=backdropMode(p);
 host.toggleAttribute("data-poster-rear-extend-off",p.heroBackdrop?.extendRight===false);
 for(const [prop,css] of Object.entries({...variables(p.layout),...mapVariables(p.mapLayout),
  ...backdropVariables(p.heroBackdrop),...backdropPlacementVariables(p.matchPlacement?.backdrop)})) host.style.setProperty(prop,css);
 applyTextPositions(p.matchPlacement?.text);
}
function save(p:ArtworkLayout){
 try{
  localStorage.setItem(key,encode(p.layout,p.mapLayout,p.heroBackdrop,p.matchPlacement,p.visibility));
  apply(p);
  window.dispatchEvent(new Event(eventName));
  return true;
 }catch{return false;}
}
export function usePosterLayout(){
 useEffect(()=>{
  const refresh=()=>apply(readPair());
  const storage=(e:StorageEvent)=>{if(e.key===null||e.key===key)refresh()};
  const cleanupPositions=mountTextPositions(document.getElementById("root")??document.body);
  refresh();window.addEventListener(eventName,refresh);window.addEventListener("storage",storage);
  return ()=>{window.removeEventListener(eventName,refresh);window.removeEventListener("storage",storage);
  cleanupPositions();applyTextPositions(undefined);
  delete document.documentElement.dataset.posterArtBackdrop;
  document.documentElement.removeAttribute("data-poster-rear-extend-off");
  document.documentElement.removeAttribute("data-poster-ambient-moved");
  document.documentElement.removeAttribute("data-poster-hidden");
 for(const k of Object.keys({...variables(initial),...mapVariables(initialMap),...backdropVariables(),...backdropPlacementVariables()}))document.documentElement.style.removeProperty(k)};
 },[]);
}
function useArtDrag(active:boolean,backdropSelected:boolean,onDraft:(p:ArtworkLayout,part:DragPart)=>void){
 const notify=useRef(onDraft);notify.current=onDraft;
 useEffect(()=>{
  if(!active||!backdropSelected)return;
  document.documentElement.setAttribute("data-poster-drag-backdrop","");
  return()=>document.documentElement.removeAttribute("data-poster-drag-backdrop");
 },[active,backdropSelected]);
 useEffect(()=>{
  if(!active)return;
  type Axis={start:number;anchor:number;length:number;min:number;edge:number};
  type Drag={part:DragPart;x:number;y:number;id:number;hit:HTMLElement;base:ArtworkLayout;latest:ArtworkLayout;
    axes?:[Axis,Axis];backdropRoom?:number;backdropLeft?:number;rowHeight?:number;moved:boolean};
  let drag:Drag|undefined;
  const start=(e:PointerEvent)=>{
   if(e.button!==0||!e.isPrimary||drag||!(e.target instanceof Element))return;
   const origin=e.target,row=origin.closest<HTMLElement>(".accountMatch .stripe");
   if(!row||origin.closest(".posterEditingDock,.mm-playerWindow,.card"))return;
   const p=readPair();
   let hit=origin.closest<HTMLElement>(".posterAmbientDrag"),part:DragPart;
   let axes:Drag["axes"],backdropRoom:number|undefined,backdropLeft:number|undefined,rowHeight:number|undefined;
   if(hit){
    if(!document.documentElement.hasAttribute("data-poster-drag-backdrop")||backdropMode(p)==="off")return;
    const box=row.getBoundingClientRect();
    const heroWidth=row.closest(".accountMatch")?.getAttribute("data-game")==="lol"?670:240;
    const width=Math.min(box.width*.72,heroWidth);
    backdropRoom=Math.max(1,box.width-width);backdropLeft=Math.max(1,width/2);rowHeight=box.height;
    part="backdrop";
   }else{
    if(origin.closest("button,a,input,select,textarea,[contenteditable]"))return;
    const copy=origin.closest<HTMLElement>("[data-poster-copy]");
    if(copy){
     const k=copy.dataset.posterCopy as TextPart;
     if(!textParts.includes(k)||p.visibility?.[k]===false)return;
     const shifted=copy.hasAttribute("data-poster-copy-moved");
     // Measure the width it will have after switching from a grid column to a moved label.
     if(!shifted)copy.setAttribute("data-poster-copy-moved","");
     const b=copy.getBoundingClientRect(),r=row.getBoundingClientRect();
     const arrow=row.querySelector(".matchExpand svg")?.getBoundingClientRect();
     const shift=(k:"x"|"y")=>parseFloat(copy.style.getPropertyValue("--mmp-copy-"+k))||0;
     axes=[
      {start:b.left-r.left,anchor:b.left-r.left-shift("x"),length:b.width,min:6,edge:Math.min(r.width-6,arrow?.width?arrow.left-r.left-7:Infinity)},
      {start:b.top-r.top,anchor:b.top-r.top-shift("y"),length:b.height,min:4,edge:r.height-4},
     ];
     if(!shifted)copy.removeAttribute("data-poster-copy-moved");
     if(!b.width||!b.height)return;
     hit=copy;part=k;
    }else{
     hit=origin.closest<HTMLElement>(".matchHeroBackdrop,.mapStripe");
     if(!hit&&row.closest('.accountMatch[data-game="lol"]')){
      const art=row.querySelector<HTMLElement>(".matchHeroArt");
      if(art&&getComputedStyle(art).display!=="none"&&e.clientX<art.getBoundingClientRect().right)
       hit=art.closest<HTMLElement>(".matchHeroBackdrop");
     }
     if(!hit)return;
     const isMap=hit.matches(".mapStripe");
     if(p.visibility?.[isMap?"mapArt":"poster"]===false)return;
     const picture=hit.querySelector<HTMLElement>(isMap?".matchStripeMapArt img":".matchHeroArt");
     if(!picture||getComputedStyle(picture).display==="none"||!picture.matches("img")&&!picture.querySelector("img"))return;
     part=isMap?"mapLayout":"layout";
    }
   }
   try{hit.setPointerCapture(e.pointerId)}catch{return}
   e.preventDefault();
   drag={part,x:e.clientX,y:e.clientY,id:e.pointerId,hit,base:p,latest:p,axes,backdropRoom,backdropLeft,rowHeight,moved:false};
   notify.current(p,part);
  };
  const shift=(e:PointerEvent)=>{
   if(!drag||drag.id!==e.pointerId)return;
   const {part,base,axes,backdropRoom,backdropLeft,rowHeight}=drag,dx=e.clientX-drag.x,dy=e.clientY-drag.y;
   if(!drag.moved&&Math.hypot(dx,dy)<3)return;
   drag.moved=true;
   if(part==="layout"||part==="mapLayout"){
    const old=base[part];
    drag.latest={...base,[part]:{...old,panX:clamp(Math.round(old.panX+dx*100/frame.width),...layoutRange(part,"panX")),
     panY:clamp(Math.round(old.panY+dy*100/frame.height),...layoutRange(part,"panY"))}};
   }else if(part==="backdrop"&&backdropRoom&&backdropLeft&&rowHeight){
    const p=positionOf(base,part);
    const x=p.x*(p.x<0?backdropLeft:backdropRoom)/100+dx;
    drag.latest=withPosition(base,part,{x:clamp(Math.round(x*100/(x<0?backdropLeft:backdropRoom)),...backdropHorizontalRange),
      y:clamp(Math.round(p.y-dy*100/rowHeight),-100,100)});
   }else if(axes){
    const from=(a:Axis,delta:number)=>placementPercent(a.start+delta,a.anchor,a.length,a.min,a.edge);
    drag.latest=withPosition(base,part,{x:from(axes[0],dx),y:from(axes[1],dy)});
   }
   apply(drag.latest);notify.current(drag.latest,part);
  };
  const finish=(cancel:boolean,id?:number)=>{
   if(!drag||(id!==undefined&&id!==drag.id))return;
   const d=drag;drag=undefined;
   if(d.hit.hasPointerCapture(d.id))d.hit.releasePointerCapture(d.id);
   if(cancel||(d.moved&&!save(d.latest))){apply(d.base);notify.current(d.base,d.part);}
  };
  const move=(e:PointerEvent)=>{
   if(e.pointerType==="mouse"&&!e.buttons){finish(false,e.pointerId);return;}
   shift(e);
  };
  const end=(e:PointerEvent)=>{
   if(e.type==="pointerup"&&drag?.moved)shift(e);
   finish(e.type!=="pointerup",e.pointerId);
  };
  const blur=()=>finish(true);
  const keyboard=(e:KeyboardEvent)=>{
   if(!(e.target instanceof HTMLElement)||!e.target.matches(".posterAmbientDrag"))return;
   const vectors:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]};
   if(!vectors[e.key]||e.ctrlKey||e.metaKey||e.altKey)return;
   e.preventDefault();e.stopPropagation();
   const p=readPair(),o=positionOf(p,"backdrop"),[x,y]=vectors[e.key],step=e.shiftKey?10:1;
   const next=withPosition(p,"backdrop",{x:clamp(o.x+x*step,0,100),y:clamp(o.y+y*step,-100,100)});
   if(save(next))notify.current(next,"backdrop");
  };
  window.addEventListener("pointerdown",start);
  // WebView2 can release capture mid-drag; keep following events on the window.
  window.addEventListener("pointermove",move,true);
  window.addEventListener("pointerup",end,true);
  window.addEventListener("pointercancel",end,true);
  window.addEventListener("blur",blur);
  window.addEventListener("keydown",keyboard,true);
  return ()=>{
   if(drag){const d=drag;drag=undefined;if(d.hit.hasPointerCapture(d.id))d.hit.releasePointerCapture(d.id);apply(readPair())}
   window.removeEventListener("pointerdown",start);window.removeEventListener("pointermove",move,true);
   window.removeEventListener("pointerup",end,true);window.removeEventListener("pointercancel",end,true);
   window.removeEventListener("blur",blur);
   window.removeEventListener("keydown",keyboard,true);
  };
 },[active]);
}
const sliderLabels={zoom:"缩放",panX:"水平位置",panY:"垂直位置",fadeWidth:"渐隐宽度",fadeStrength:"渐隐强度"} as const;
export function PosterSettings({onLive,game,live=false}:{onLive?:()=>void;game:Game;live?:boolean}){
 const ref=useRef<HTMLInputElement>(null), [msg,setMsg]=useState(""), [look,setLook]=useState(readPair);
 const [selectedCopy,setSelectedCopy]=useState<TextPart>("hero");
 const [dragBackdrop,setDragBackdrop]=useState(false);
 const backgroundShown=backdropMode(look)==="custom"||(backdropMode(look)==="original"&&game==="lol");
 useArtDrag(live,dragBackdrop&&backgroundShown,(p,part)=>{
  setLook(p);
  if(textParts.includes(part as TextPart))setSelectedCopy(part as TextPart);
 });
 useEffect(()=>{
  const update=()=>setLook(readPair());
  window.addEventListener(eventName,update);
  window.addEventListener("storage",update);
  return()=>{window.removeEventListener(eventName,update);window.removeEventListener("storage",update)};
 },[]);
 const applySetting=(p:ArtworkLayout,m?:string)=>{
  if(save(p)){setLook(p); if(m)setMsg(m);}else setMsg("当前无法保存构图设置。");
 };
 const exportConfig=()=>{
  const url=URL.createObjectURL(new Blob([encode(look.layout,look.mapLayout,look.heroBackdrop,look.matchPlacement,look.visibility)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="MyMoment-海报与地图构图.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 function visibility(name:VisibilityPart,label:string){
  const shown=name==="backdrop"?backgroundShown:look.visibility?.[name]!==false;
  return <label className="posterVisibilityCheck">
    <input type="checkbox" data-visibility-control={name} checked={shown} aria-label={label.startsWith("显示")?label:"显示"+label}
      onChange={e=>{
       const enabled=e.currentTarget.checked;
       const p={...look,visibility:{...look.visibility,[name]:enabled}};
       if(name==="backdrop"&&enabled&&look.heroBackdrop?.opacity===0)
        p.heroBackdrop={...look.heroBackdrop,opacity:initialBackdrop.opacity};
       if(name==="backdrop"&&!enabled)setDragBackdrop(false);
       applySetting(p);
      }} />
    <span>{label}</span>
  </label>;
 }
 function part(name:Part,label:string){
  return <details open={name==="layout"||!live}>
   <summary>{label}</summary>
   {visibility(name==="layout"?"poster":"mapArt","显示"+label)}
   {(Object.entries(sliderLabels) as [keyof Layout,string][]).map(([k,title])=>{
      const [min,max]=layoutRange(name,k);
      return <label className="posterRange" key={k}>
       <span>{title}<output>{look[name][k]}%</output></span>
       <input type="range" aria-label={label+" "+title} data-art-control={name+"."+k} min={min} max={max} step={1}
         value={look[name][k]} onChange={e=>applySetting({...look,[name]:{...look[name],[k]:Number(e.currentTarget.value)}})} />
      </label>;
   })}
  </details>;
 }
 function positionControls(name:MovePart){
  const p=positionOf(look,name),label=name==="backdrop"?"海报背景":textLabels[name];
  return <>
   {([["x","水平位置"],["y","垂直位置"]] as const).map(([axis,title])=>(
    <label className="posterRange" key={name+"-"+axis}>
     <span>{title}<output>{p[axis]}%</output></span>
     <input type="range" aria-label={label+" "+title} data-placement-control={name+"."+axis}
       min={name==="backdrop"&&axis==="x"?backdropHorizontalRange[0]:-100} max={100} step={1} value={p[axis]}
       onChange={e=>applySetting(withPosition(look,name,{...p,[axis]:e.currentTarget.valueAsNumber}))} />
    </label>
   ))}
  </>;
 }
 return <fieldset className="posterTune">
 <legend>条目构图（两款游戏共用）</legend>
 <small>{live?"直接拖动条目里的海报、地图或文字；也可用滑块。":"海报、地图、模糊背景和条目文字可独立调整与关闭，设置即时保存。"} </small>
 {onLive&&<Button type="button" onClick={onLive}>在录像列表调节</Button>}
 {part("layout","英雄海报")}
 <details className="posterBackdropControls" open={!live}>
  <summary>海报背景</summary>
  {visibility("backdrop","显示海报背景")}
  <small>{look.heroBackdrop||isMoved(look.matchPlacement?.backdrop)?"两款同步。模糊 0px 保持清晰，不透明度 0% 完全关闭；人物前景不动。":"沿用原效果：英雄联盟 9px / 40%，无畏契约无此背景。首次调整后两款同步。"}</small>
  {([["blur","模糊程度","px"],["zoom","缩放","%"],["opacity","不透明度","%"],["fadeWidth","右侧渐隐宽度","%"],["fadeStrength","右侧渐隐强度","%"]] as const).map(([k,label,unit])=>{
    const b=look.heroBackdrop??initialBackdrop, [min,max]=backdropRanges[k];
     const value=b[k]??backdropControlDefaults[k as keyof typeof backdropControlDefaults];
    return <label className="posterRange" key={k}>
      <span>{label}<output>{value}{unit}</output></span>
      <input type="range" aria-label={"海报背景 "+label} data-backdrop-control={k} min={min} max={max} step={1}
        value={value} onChange={e=>applySetting({...look,heroBackdrop:{...b,[k]:e.currentTarget.valueAsNumber} as HeroBackdrop})} />
    </label>;
  })}
  <label className="posterRange"><span>右侧柔和延伸</span>
    <input type="checkbox" checked={look.heroBackdrop?.extendRight!==false} onChange={e=>applySetting({...look,heroBackdrop:{...(look.heroBackdrop??initialBackdrop),extendRight:e.currentTarget.checked}})} />
  </label>
  {positionControls("backdrop")}
  <small>水平 0% / 100% 分别靠条目左 / 右边。垂直位置只移动底图取景。</small>
  <div className="posterActions">
    {live&&<Button type="button" disabled={!backgroundShown} aria-pressed={dragBackdrop&&backgroundShown}
      onClick={()=>setDragBackdrop(!dragBackdrop)}>{dragBackdrop&&backgroundShown?"结束拖动背景":"在条目上拖动背景"}</Button>}
    <Button type="button" onClick={()=>{
      const {heroBackdrop:_,visibility:flags,...withoutBackdrop}=withPosition(look,"backdrop",originPoint);
      const next={...flags};delete next.backdrop;setDragBackdrop(false);
      applySetting({...withoutBackdrop,visibility:Object.keys(next).length?next:undefined},"已恢复原来的海报背景。");
    }}>恢复原背景</Button>
  </div>
 </details>
 {part("mapLayout","地图图片")}
 <details className="posterCopyControls" open={!live}>
  <summary>条目文字位置</summary>
  <small>取消勾选可隐藏该组，不会清空位置。</small>
  <div className="posterVisibilityList" aria-label="显示条目文字">
   {textParts.map(k=><div key={k}>{visibility(k,textLabels[k])}</div>)}
  </div>
  <select aria-label="条目文字组" value={selectedCopy} onChange={e=>{
    const next=e.currentTarget.value as TextPart;
    if(textParts.includes(next))setSelectedCopy(next);
  }}>{textParts.map(p=><option value={p} key={p}>{textLabels[p]}</option>)}</select>
  {positionControls(selectedCopy)}
  <small>0% 跟随默认排版。窄窗口会暂时将文字留在各自的列，放宽窗口后恢复水平位置。</small>
  <div className="posterActions">
   <Button type="button" onClick={()=>applySetting(withPosition(look,selectedCopy,originPoint),"已恢复该组文字的位置。")}>恢复这组默认位置</Button>
   <Button type="button" data-even-match-fields onClick={()=>{
    const balanced=(["result","time","map"] as const).reduce((p,part)=>withPosition(p,part,originPoint),look);
    applySetting(balanced,"已均匀排列其他字段；英雄名称、战绩和所有图片位置保持不变。");
   }}>均匀排列其他字段</Button>
  </div>
 </details>
 <div className="posterActions">
  <Button type="button" onClick={()=>ref.current?.click()}>导入构图 JSON</Button>
  <input ref={ref} type="file" accept=".json,application/json" hidden onChange={async e=>{
    const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(!f)return;
    try{if(f.size>16384)throw Error("文件过大，请选用构图方案 JSON。");
      applySetting(decodePair(await f.text()),"已将构图方案应用到两款游戏。");
    }catch(error){setMsg(error instanceof Error?error.message:"文件无法读取。")}
  }} />
  <Button type="button" onClick={exportConfig}>导出构图 JSON</Button>
  <Button type="button" onClick={()=>applySetting(defaults(),"已恢复条目的默认构图。")}>恢复默认</Button>
 </div>
 {msg&&<small role="status">{msg}</small>}
 </fieldset>;
}

const dockLocationKey="mymoment.poster-editor-window.v1";
type DockPoint={x:number;y:number};
function readDockLocation():DockPoint|null{
 try{
  const p=JSON.parse(localStorage.getItem(dockLocationKey)||"null");
  if(p&&typeof p.x==="number"&&typeof p.y==="number"&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1)return p;
 }catch{}
 return null;
}
export function PosterDock({game,close}:{game:Game;close:()=>void}){
 const pane=useRef<HTMLElement>(null);
 const stored=useRef(readDockLocation());
 const drag=useRef<{id:number;dx:number;dy:number;before:DockPoint|null;handle:HTMLDivElement}|null>(null);
 const place=(want?:DockPoint,save=false)=>{
  const el=pane.current;if(!el)return;
  const dx=Math.max(0,document.documentElement.clientWidth-el.offsetWidth);
  const dy=Math.max(0,document.documentElement.clientHeight-el.offsetHeight);
  const mX=Math.min(6,dx/2),mY=Math.min(6,dy/2);
  if(!want&&!stored.current){el.style.removeProperty("left");el.style.removeProperty("top");el.style.removeProperty("bottom");return;}
  const x=Math.round(clamp(want?.x??dx*(stored.current?.x??0),mX,dx-mX));
  const y=Math.round(clamp(want?.y??dy*(stored.current?.y??1),mY,dy-mY));
  el.style.left=x+"px";el.style.top=y+"px";el.style.bottom="auto";
  if(save){
   const fraction=(value:number,room:number,margin:number)=>!room||value<=margin+.6?0:
    value>=room-margin-.6?1:value/room;
   stored.current={x:fraction(x,dx,mX),y:fraction(y,dy,mY)};
   try{localStorage.setItem(dockLocationKey,JSON.stringify(stored.current))}catch{}
  }
 };
 useLayoutEffect(()=>{
  const reset=()=>{if(!drag.current)place()};
  const move=(e:PointerEvent)=>{
   const d=drag.current;
   if(!d||d.id!==e.pointerId)return;
   if(e.pointerType==="mouse"&&!e.buttons){finish(e.pointerId,false);return;}
   place({x:e.clientX-d.dx,y:e.clientY-d.dy});
  };
  const stop=(e:PointerEvent)=>finish(e.pointerId,e.type==="pointercancel");
  const lostWindow=()=>{if(drag.current)finish(drag.current.id,true)};
  const ro=new ResizeObserver(reset);
  if(pane.current)ro.observe(pane.current);
  reset();window.addEventListener("resize",reset,{passive:true});
  window.addEventListener("pointermove",move,true);
  window.addEventListener("pointerup",stop,true);
  window.addEventListener("pointercancel",stop,true);
  window.addEventListener("blur",lostWindow);
  return()=>{
   lostWindow();ro.disconnect();window.removeEventListener("resize",reset);
   window.removeEventListener("pointermove",move,true);window.removeEventListener("pointerup",stop,true);
   window.removeEventListener("pointercancel",stop,true);window.removeEventListener("blur",lostWindow);
  };
 },[]);
 const begin=(e:ReactPointer<HTMLDivElement>)=>{
  if(!e.isPrimary||e.button!==0||!pane.current||drag.current)return;
  const r=pane.current.getBoundingClientRect(),handle=e.currentTarget;
  try{handle.setPointerCapture(e.pointerId)}catch{return}
  drag.current={id:e.pointerId,dx:e.clientX-r.x,dy:e.clientY-r.y,before:stored.current,handle};
  handle.focus({preventScroll:true});e.preventDefault();
 };
 function finish(id:number,cancel:boolean){
  const d=drag.current;
  if(!d||d.id!==id)return;
  drag.current=null;
  if(d.handle.hasPointerCapture(d.id))d.handle.releasePointerCapture(d.id);
  if(cancel){stored.current=d.before;place();return;}
  const r=pane.current?.getBoundingClientRect();if(r)place({x:r.x,y:r.y},true);
 }
 const nudge=(e:ReactKey<HTMLDivElement>)=>{
  if(!pane.current||e.ctrlKey||e.metaKey||e.altKey)return;
  const ways:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
  const way=ways[e.key];if(!way)return;
  e.preventDefault();e.stopPropagation();
  const r=pane.current.getBoundingClientRect(),s=e.shiftKey?40:10;
  place({x:r.x+way[0]*s,y:r.y+way[1]*s},true);
 };
 return <section className="posterEditingDock" ref={pane} aria-label="在录像列表调节构图">
  <div className="posterDockHead">
   <div className="posterDockGrip" tabIndex={0} role="group" title="拖动标题移动面板，也可以用方向键"
     aria-label="移动构图面板" onPointerDown={begin} onKeyDown={nudge}>
    <GripVertical size={15} aria-hidden="true" /><h2>构图实时预览</h2>
   </div>
   <Button variant="icon" onClick={close} aria-label="关闭构图调节"><X aria-hidden="true" /></Button>
  </div>
  <PosterSettings live game={game} />
 </section>;
}
