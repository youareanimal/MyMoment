import {Button} from "./components";
import {useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent as ReactKey,type PointerEvent as ReactPointer} from "react";
import {GripVertical,X} from "lucide-react";
import type {Game} from "./model";
import {decodePosterProfiles,encodePosterProfiles,defaultPosterProfiles,posterFor,posterGames,posterProfileKey,readPosterProfiles,updatePosterProfile,
  initial,initialMap,initialBackdrop,backdropControlDefaults,backdropRanges,backdropVariables,key,variables,mapVariables,layoutRange,backdropHorizontalRange,frame,
  backdropPlacementVariables,originPoint,isMoved,textParts,visibilityParts,backdropMode,backdropShown,placementPercent,fadeDefaults,fadeSettings,withFadeSettings,fadeDirectionAngles,fadeDirectionLabels,ambientCopiesSpacingRange,ambientCopiesSpacingDefault,
  type Layout,type ArtworkLayout,type HeroBackdrop,type PlacementPoint,type TextPart,type VisibilityPart,type PosterProfiles} from "./poster-prefs";
import {applyTextPositions,mountTextPositions,sharedHeroTextWidth} from "./poster-row-positions";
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
const scoped = (game: Game, prop: string) => "--mmp-" + game + prop.slice(5);
const artProperties = (p: ArtworkLayout) => {
 const {"--mmp-frame-w":_w,"--mmp-frame-h":_h,...pose}=variables(p.layout);
 return {...pose,...backdropVariables(p.heroBackdrop),...backdropPlacementVariables(p.matchPlacement?.backdrop)};
};
const artStateAttrs=["data-poster-ambient-games","data-poster-backdrop-games","data-poster-edge-games","data-poster-hide-art-games","data-poster-ambient-copies-games"] as const;
const scopedReady="data-poster-profile-scope";
function apply(p:PosterProfiles){
 const host=document.documentElement;
 const common=posterFor(p,"lol");
 const setStyle=(name:string,value:string)=>{
  if(host.style.getPropertyValue(name)!==value)host.style.setProperty(name,value);
 };
 const flag=(attr:string,names:readonly string[])=>{
  const value=names.join(" ");
  if(value){if(host.getAttribute(attr)!==value)host.setAttribute(attr,value);}else host.removeAttribute(attr);
 };
 const visible:Game[]=[],moved:Game[]=[],extended:Game[]=[],hiddenHero:Game[]=[],copies:Game[]=[];
 for(const game of posterGames){
  const art=posterFor(p,game);
  if(art.visibility?.poster===false)hiddenHero.push(game);
  if(backdropShown(game,art)){
   visible.push(game);
   if(isMoved(art.matchPlacement?.backdrop)||art.visibility?.backdrop===true)moved.push(game);
   if(art.heroBackdrop?.extendRight!==false)extended.push(game);
   if(art.heroBackdrop?.ambientCopiesSpacing!==undefined)copies.push(game);
  }
  for(const [name,value] of Object.entries(artProperties(art)))setStyle(scoped(game,name),value);
 }
 flag(artStateAttrs[0],moved);flag(artStateAttrs[1],visible);
 flag(artStateAttrs[2],extended);flag(artStateAttrs[3],hiddenHero);flag(artStateAttrs[4],copies);
 // The original global LoL values stay available even with a cached older stylesheet.
 // Activating per-game selectors requires the exact companion CSS already in the DOM.
 const oldMoved=isMoved(common.matchPlacement?.backdrop)||common.visibility?.backdrop===true;
 host.toggleAttribute("data-poster-ambient-moved",oldMoved);
 host.dataset.posterArtBackdrop=backdropMode(common);
 host.toggleAttribute("data-poster-rear-extend-off",common.heroBackdrop?.extendRight===false);
 flag("data-poster-hidden",visibilityParts.filter(k=>common.visibility?.[k]===false));
 for(const [name,value] of Object.entries({...variables(common.layout),...mapVariables(common.mapLayout),
  ...backdropVariables(common.heroBackdrop),...backdropPlacementVariables(common.matchPlacement?.backdrop)}))
  setStyle(name,value);
 host.toggleAttribute(scopedReady,getComputedStyle(host).getPropertyValue("--mmp-poster-profile-css").trim()==="3");
 const sharedTextRails=p.shared.sharedTextRails===true;
 host.toggleAttribute("data-poster-shared-text-rails",sharedTextRails);
 applyTextPositions(p.shared.text,sharedTextRails);
}
function saveProfiles(p:PosterProfiles){
 try{
  localStorage.setItem(posterProfileKey,encodePosterProfiles(p));
  apply(p);
  window.dispatchEvent(new Event(eventName));
  return true;
 }catch{return false;}
}
function save(game:Game,p:ArtworkLayout){
 return saveProfiles(updatePosterProfile(readPosterProfiles(),game,p));
}
function draft(game:Game,p:ArtworkLayout){
 apply(updatePosterProfile(readPosterProfiles(),game,p));
}
export function bannerVisibility(game:Game){
 const flags=posterFor(readPosterProfiles(),game).visibility;
 return {map:flags?.mapArt!==false,name:flags?.map!==false,poster:flags?.poster!==false};
}
export function setBannerVisibility(game:Game, value:Partial<ReturnType<typeof bannerVisibility>>){
 const p=posterFor(readPosterProfiles(),game),visibility={...p.visibility};
 if(value.map!==undefined)visibility.mapArt=value.map;
 if(value.name!==undefined)visibility.map=value.name;
 if(value.poster!==undefined)visibility.poster=value.poster;
 return save(game,{...p,visibility});
}
export function usePosterLayout(){
 useLayoutEffect(()=>{
  const refresh=()=>apply(readPosterProfiles());
  const storage=(e:StorageEvent)=>{if(e.key===null||e.key===key||e.key===posterProfileKey)refresh()};
  const cleanupPositions=mountTextPositions(document.getElementById("root")??document.body);
  refresh();window.addEventListener(eventName,refresh);window.addEventListener("storage",storage);
  return ()=>{
   window.removeEventListener(eventName,refresh);window.removeEventListener("storage",storage);
   cleanupPositions();applyTextPositions(undefined);
   const host=document.documentElement;
   for(const attr of [...artStateAttrs,scopedReady,"data-poster-hidden","data-poster-shared-text-rails","data-poster-ambient-moved","data-poster-art-backdrop","data-poster-rear-extend-off"])host.removeAttribute(attr);
   for(const prop of Object.keys({...variables(initial),...mapVariables(initialMap),...backdropVariables(),...backdropPlacementVariables()}))host.style.removeProperty(prop);
   for(const game of posterGames)for(const prop of Object.keys(artProperties(posterFor(defaultPosterProfiles(),game))))host.style.removeProperty(scoped(game,prop));
  };
 },[]);
}
function useArtDrag(active:boolean,game:Game,backdropSelected:boolean,onDraft:(p:ArtworkLayout,part:DragPart)=>void){
 const notify=useRef(onDraft);notify.current=onDraft;
 useEffect(()=>{
  if(!active||!backdropSelected)return;
  document.documentElement.setAttribute("data-poster-drag-backdrop",game);
  return()=>document.documentElement.removeAttribute("data-poster-drag-backdrop");
 },[active,backdropSelected,game]);
 useEffect(()=>{
  if(!active)return;
  type Axis={start:number;anchor:number;length:number;min:number;edge:number};
  type Drag={part:DragPart;x:number;y:number;id:number;hit:HTMLElement;base:ArtworkLayout;latest:ArtworkLayout;
    axes?:[Axis,Axis];backdropRoom?:number;backdropLeft?:number;rowHeight?:number;moved:boolean};
  let drag:Drag|undefined;
  const start=(e:PointerEvent)=>{
   if(e.button!==0||!e.isPrimary||drag||!(e.target instanceof Element))return;
   const origin=e.target,row=origin.closest<HTMLElement>(".accountMatch .stripe");
   if(!row||row.closest(".accountMatch")?.getAttribute("data-game")!==game||origin.closest(".posterEditingDock,.mm-playerWindow,.card"))return;
   const p=posterFor(readPosterProfiles(),game);
   let hit=origin.closest<HTMLElement>(".posterAmbientDrag"),part:DragPart;
   let axes:Drag["axes"],backdropRoom:number|undefined,backdropLeft:number|undefined,rowHeight:number|undefined;
   if(hit){
    if(document.documentElement.getAttribute("data-poster-drag-backdrop")!==game||!backdropShown(game,p))return;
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
     let origin=b;
     if(k==="hero"){copy.dataset.mmReadOrigin="";origin=copy.getBoundingClientRect();delete copy.dataset.mmReadOrigin;}
     const shift=(axis:"x"|"y")=>k==="hero"?(axis==="x"?b.left-origin.left:b.top-origin.top):(parseFloat(copy.style.getPropertyValue("--mmp-copy-"+axis))||0);
     const commonHero=k==="hero"&&p.matchPlacement?.sharedTextRails===true&&
       getComputedStyle(copy).getPropertyValue("--mmp-row-auto-placement").trim()!=="1";
     axes=[
      {start:b.left-r.left,anchor:b.left-r.left-shift("x"),length:commonHero?sharedHeroTextWidth(copy):b.width,min:6,edge:Math.min(r.width-6,arrow?.width?arrow.left-r.left-7:Infinity)},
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
   draft(game,drag.latest);notify.current(drag.latest,part);
  };
  const finish=(cancel:boolean,id?:number)=>{
   if(!drag||(id!==undefined&&id!==drag.id))return;
   const d=drag;drag=undefined;
   if(d.hit.hasPointerCapture(d.id))d.hit.releasePointerCapture(d.id);
   if(cancel||(d.moved&&!save(game,d.latest))){
    const current=readPosterProfiles();apply(current);notify.current(posterFor(current,game),d.part);
   }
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
   if(!(e.target instanceof HTMLElement)||!e.target.matches(".posterAmbientDrag")
     || e.target.closest(".accountMatch")?.getAttribute("data-game")!==game)return;
   const vectors:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]};
   if(!vectors[e.key]||e.ctrlKey||e.metaKey||e.altKey)return;
   e.preventDefault();e.stopPropagation();
   const p=posterFor(readPosterProfiles(),game),o=positionOf(p,"backdrop"),[x,y]=vectors[e.key],step=e.shiftKey?10:1;
   const next=withPosition(p,"backdrop",{x:clamp(o.x+x*step,...backdropHorizontalRange),y:clamp(o.y+y*step,-100,100)});
   if(save(game,next))notify.current(next,"backdrop");
  };
  window.addEventListener("pointerdown",start);
  // WebView2 can release capture mid-drag; keep following events on the window.
  window.addEventListener("pointermove",move,true);
  window.addEventListener("pointerup",end,true);
  window.addEventListener("pointercancel",end,true);
  window.addEventListener("blur",blur);
  window.addEventListener("keydown",keyboard,true);
  return ()=>{
   if(drag){const d=drag;drag=undefined;if(d.hit.hasPointerCapture(d.id))d.hit.releasePointerCapture(d.id);apply(readPosterProfiles())}
   window.removeEventListener("pointerdown",start);window.removeEventListener("pointermove",move,true);
   window.removeEventListener("pointerup",end,true);window.removeEventListener("pointercancel",end,true);
   window.removeEventListener("blur",blur);
   window.removeEventListener("keydown",keyboard,true);
  };
 },[active,game]);
}
const sliderLabels={zoom:"缩放",panX:"水平位置",panY:"垂直位置"} as const;

export function PosterSettings({onLive,game,live=false}:{onLive?:()=>void;game:Game;live?:boolean}){
 const ref=useRef<HTMLInputElement>(null), [msg,setMsg]=useState(""), [profiles,setProfiles]=useState(readPosterProfiles);
 const profilesRef=useRef(profiles), frameRef=useRef(0), saveTimerRef=useRef<number|undefined>(undefined), pendingRef=useRef<PosterProfiles|undefined>(undefined);
 const look=posterFor(profiles,game);
 const gameName=game==="val"?"无畏契约":"英雄联盟";
 const [selectedCopy,setSelectedCopy]=useState<TextPart>("hero");
 const [dragBackdrop,setDragBackdrop]=useState(false);
 const backgroundShown=backdropShown(game,look);
 useArtDrag(live,game,dragBackdrop&&backgroundShown,(p,part)=>{
  const next=updatePosterProfile(profilesRef.current,game,p);
  profilesRef.current=next;
  setProfiles(next);
  if(textParts.includes(part as TextPart))setSelectedCopy(part as TextPart);
 });
 useEffect(()=>{setDragBackdrop(false);setMsg("");},[game]);
 useEffect(()=>{
  const update=()=>{
   const next=readPosterProfiles();
   profilesRef.current=next;
   setProfiles(next);
  };
  window.addEventListener(eventName,update);
  window.addEventListener("storage",update);
  return()=>{window.removeEventListener(eventName,update);window.removeEventListener("storage",update)};
 },[]);
 useEffect(()=>()=>{
  if(saveTimerRef.current!==undefined){clearTimeout(saveTimerRef.current);saveTimerRef.current=undefined;}
  if(frameRef.current){cancelAnimationFrame(frameRef.current);frameRef.current=0;}
  const pending=pendingRef.current;pendingRef.current=undefined;
  if(pending){try{localStorage.setItem(posterProfileKey,encodePosterProfiles(pending));window.dispatchEvent(new Event(eventName));}catch{}}
 },[]);
 const persist=(p:PosterProfiles)=>{
  try{
   localStorage.setItem(posterProfileKey,encodePosterProfiles(p));
   window.dispatchEvent(new Event(eventName));
   return true;
  }catch{return false;}
 };
 const flushPending=()=>{
  if(saveTimerRef.current!==undefined){clearTimeout(saveTimerRef.current);saveTimerRef.current=undefined;}
  if(frameRef.current){cancelAnimationFrame(frameRef.current);frameRef.current=0;}
  const pending=pendingRef.current;pendingRef.current=undefined;
  if(pending){apply(pending);if(!persist(pending))setMsg("当前无法保存构图设置。");}
 };
 const commit=(p:PosterProfiles,m?:string)=>{
  profilesRef.current=p;
  setProfiles(p);
  pendingRef.current=p;
  if(m){flushPending();setMsg(m);return;}
  if(frameRef.current)cancelAnimationFrame(frameRef.current);
  frameRef.current=requestAnimationFrame(()=>{
   frameRef.current=0;
   const latest=pendingRef.current;
   if(latest)apply(latest);
  });
  if(saveTimerRef.current!==undefined)clearTimeout(saveTimerRef.current);
  saveTimerRef.current=window.setTimeout(()=>{
   saveTimerRef.current=undefined;
   const latest=pendingRef.current;
   pendingRef.current=undefined;
   if(latest&&!persist(latest))setMsg("当前无法保存构图设置。");
  },120);
 };
 const applySetting=(p:ArtworkLayout,m?:string)=>commit(updatePosterProfile(profilesRef.current,game,p),m);
 const exportConfig=()=>{
  flushPending();
  const url=URL.createObjectURL(new Blob([encodePosterProfiles(readPosterProfiles())],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="MyMoment-两款游戏条目构图.json";a.click();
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
 function fadeControls(label:string,value:{fadeWidth?:number;fadeStrength?:number;fade?:import("./poster-prefs").FadeSettings},onChange:(fade:import("./poster-prefs").FadeSettings)=>void){
  const fade=fadeSettings(value);
  const update=(patch:Partial<import("./poster-prefs").FadeSettings>)=>onChange({...fade,...patch});
  return <fieldset className="posterFadeControls">
   <legend>{label}渐隐</legend>
   <label className="posterRange"><span>最小不透明度<output>{fade.minOpacity}%</output></span>
    <input type="range" min={0} max={100} step={1} value={fade.minOpacity} aria-label={label+"最小不透明度"}
      onChange={e=>update({minOpacity:e.currentTarget.valueAsNumber})} />
   </label>
   <label className="posterRange"><span>开始位置<output>{fade.start}%</output></span>
    <input type="range" min={0} max={100} step={1} value={fade.start} aria-label={label+"渐隐开始"}
      onChange={e=>update({start:Math.min(e.currentTarget.valueAsNumber,fade.end)})} />
   </label>
   <label className="posterRange"><span>结束位置<output>{fade.end}%</output></span>
    <input type="range" min={fade.start} max={100} step={1} value={fade.end} aria-label={label+"渐隐结束"}
      onChange={e=>update({end:e.currentTarget.valueAsNumber})} />
   </label>
   <label className="posterRange"><span>方向</span>
    <select value={fade.direction} aria-label={label+"渐隐方向"}
      onChange={e=>update({direction:e.currentTarget.value as import("./poster-prefs").FadeDirection})}>
      {(Object.keys(fadeDirectionLabels) as import("./poster-prefs").FadeDirection[]).map(direction=><option key={direction} value={direction}>{fadeDirectionLabels[direction]}</option>)}
    </select>
   </label>
   {fade.direction==="angle"&&<label className="posterRange"><span>角度<output>{fade.angle}°</output></span>
    <input type="range" min={0} max={360} step={1} value={fade.angle} aria-label={label+"渐隐角度"}
      onChange={e=>update({angle:e.currentTarget.valueAsNumber})} />
   </label>}
   <label className="posterRange"><span>反向</span>
    <input type="checkbox" checked={fade.reverse} aria-label={label+"反向渐隐"}
      onChange={e=>update({reverse:e.currentTarget.checked})} />
   </label>
  </fieldset>;
 }
 function part(name:Part,label:string){
  return <details open={name==="layout"||!live}>
   <summary>{label}</summary>
   {visibility(name==="layout"?"poster":"mapArt","显示"+label)}
   {(Object.entries(sliderLabels) as [Exclude<keyof Layout,"fade">,string][]).map(([k,title])=>{
      const [min,max]=layoutRange(name,k);
      return <label className="posterRange" key={k}>
       <span>{title}<output>{look[name][k]}%</output></span>
       <input type="range" aria-label={label+" "+title} data-art-control={name+"."+k} min={min} max={max} step={1}
         value={look[name][k]} onChange={e=>applySetting({...look,[name]:{...look[name],[k]:Number(e.currentTarget.value)}})} />
      </label>;
   })}
   {fadeControls(label,look[name],fade=>applySetting({...look,[name]:withFadeSettings(look[name],fade)}))}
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
 return <fieldset className="posterTune" data-poster-settings-game={game}>
 <legend>条目构图 · {gameName}</legend>
 <small>英雄海报和模糊背景只修改{gameName}；地图、文字和条目排版两款共用。</small>
 {live&&<small>可直接拖动当前录像列表里的海报、地图和文字。</small>}
 {onLive&&<Button type="button" onClick={onLive}>在录像列表调节</Button>}
 <div className="posterTuneColumns">
 <div className="posterTuneColumn">
 {part("layout","英雄海报（当前游戏）")}
 <details className="posterBackdropControls" open={!live}>
  <summary>海报背景（当前游戏）</summary>
  {visibility("backdrop","显示海报背景")}
  <small>{look.heroBackdrop||isMoved(look.matchPlacement?.backdrop)?"模糊 0px 保持清晰，不透明度 0% 完全关闭；人物前景不动。":game==="lol"?"英雄联盟原效果：模糊 9px、不透明度 40%。":"无畏契约原效果不显示海报背景；可以单独开启。"} </small>
  {([["blur","模糊程度","px"],["zoom","缩放","%"],["opacity","不透明度","%"]] as const).map(([k,label,unit])=>{
    const b=look.heroBackdrop??initialBackdrop, [min,max]=backdropRanges[k];
     const value=b[k]??backdropControlDefaults[k as keyof typeof backdropControlDefaults];
    return <label className="posterRange" key={k}>
      <span>{label}<output>{value}{unit}</output></span>
      <input type="range" aria-label={"海报背景 "+label} data-backdrop-control={k} min={min} max={max} step={1}
        value={value} onChange={e=>applySetting({...look,heroBackdrop:{...b,[k]:e.currentTarget.valueAsNumber} as HeroBackdrop})} />
    </label>;
  })}
  {fadeControls("海报背景",look.heroBackdrop??initialBackdrop,fade=>applySetting({...look,heroBackdrop:{...(look.heroBackdrop??initialBackdrop),fade}}))}
  <label className="posterRange"><span>分身间距<output>{look.heroBackdrop?.ambientCopiesSpacing??ambientCopiesSpacingDefault}px</output></span>
    <input type="range" min={ambientCopiesSpacingRange[0]} max={ambientCopiesSpacingRange[1]} step={1} value={look.heroBackdrop?.ambientCopiesSpacing??ambientCopiesSpacingDefault} aria-label="VAL 分身间距"
      onChange={e=>applySetting({...look,heroBackdrop:{...(look.heroBackdrop??initialBackdrop),ambientCopiesSpacing:e.currentTarget.valueAsNumber}})} />
  </label>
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
 </div>
 <div className="posterTuneColumn">
 {part("mapLayout","地图图片（两款共用）")}
 <details className="posterCopyControls" open={!live}>
  <summary>条目文字位置（两款共用）</summary>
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
 </div>
 </div>
 <div className="posterActions">
  <Button type="button" onClick={()=>ref.current?.click()}>导入构图 JSON</Button>
  <input ref={ref} type="file" accept=".json,application/json" hidden onChange={async e=>{
    const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(!f)return;
    try{if(f.size>16384)throw Error("文件过大，请选用构图方案 JSON。");
      commit(decodePosterProfiles(await f.text()),"已导入两款游戏的立绘、背景和共用构图。");
    }catch(error){setMsg(error instanceof Error?error.message:"文件无法读取。")}
  }} />
  <Button type="button" onClick={exportConfig}>导出构图 JSON</Button>
  <Button type="button" onClick={()=>{
   const current=readPosterProfiles();
   commit({...current,games:{...current.games,[game]:defaultPosterProfiles().games[game]}},"已恢复"+gameName+"的海报和背景；其他设置未改动。");
  }}>恢复当前游戏海报</Button>
  <Button type="button" onClick={()=>commit(defaultPosterProfiles(),"已恢复两款游戏及共用项的默认构图。")}>恢复全部构图默认</Button>
 </div>
 <small>构图 JSON 包含两款游戏；导入旧共享方案会把原海报设置复制到两款。</small>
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
