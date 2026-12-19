// The isolated editor and client share v1 JSON. New layout fields remain optional in older exports.
export const format="mymoment-poster-layout";
export const revision=1;
export const key="mymoment.shared-hero-poster.v1";
export const frame={width:240,height:102} as const;
export type Layout={zoom:number,panX:number,panY:number,fadeWidth:number,fadeStrength:number};
export type HeroBackdrop={blur:number,opacity:number,zoom?:number,fadeWidth?:number,fadeStrength?:number,extendRight?:boolean};
export const textParts=["hero","result","time","map"] as const;
export type TextPart=(typeof textParts)[number];
export type PlacementPoint={x:number,y:number};
export type TextPlacement=Partial<Record<TextPart,PlacementPoint>>;
export type MatchPlacement={backdrop?:PlacementPoint,text?:TextPlacement};
export const visibilityParts=["poster","backdrop","mapArt",...textParts] as const;
export type VisibilityPart=(typeof visibilityParts)[number];
export type PartVisibility=Partial<Record<VisibilityPart,boolean>>;
export type ArtworkLayout={layout:Layout,mapLayout:Layout,heroBackdrop?:HeroBackdrop,matchPlacement?:MatchPlacement,visibility?:PartVisibility};
export const originPoint:Readonly<PlacementPoint>={x:0,y:0};
export const isMoved=(p?:PlacementPoint)=>!!(p&&(p.x!==0||p.y!==0));
const clamp=(n:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,n));

/** Use the available distance from the default anchor to each edge, not vw. */
export function placementOffset(anchor:number,size:number,min:number,edge:number,percent:number){
  const hi=Math.max(min,edge-size);
  const center=clamp(anchor,min,hi);
  const fraction=clamp(percent,-100,100)/100;
  const placed=center+fraction*(fraction<0?center-min:hi-center);
  return placed-anchor;
}

/** Inverse of placementOffset for direct manipulation of a visible text box. */
export function placementPercent(goal:number,anchor:number,size:number,min:number,edge:number){
  const hi=Math.max(min,edge-size),center=clamp(anchor,min,hi);
  const delta=clamp(goal,min,hi)-center;
  const span=delta<0?center-min:hi-center;
  return span?Math.round(100*delta/span):0;
}
export function backdropMode(p:ArtworkLayout):"original"|"off"|"custom"{
  if(p.visibility?.backdrop===false||p.heroBackdrop?.opacity===0)return "off";
  return p.visibility?.backdrop===true||p.heroBackdrop||isMoved(p.matchPlacement?.backdrop)?"custom":"original";
}
export function backdropPlacementVariables(p:PlacementPoint=originPoint):Record<string,string>{
  return {"--mmp-ambient-x":String(p.x/100),
    "--mmp-ambient-y-up":String(Math.max(0,-p.y)/100),
    "--mmp-ambient-y-down":String(Math.max(0,p.y)/100)};
}
export const initialBackdrop:Readonly<HeroBackdrop>={blur:9,opacity:40};
export const backdropRanges:Record<Exclude<keyof HeroBackdrop,"extendRight">,[number,number]>={blur:[0,24],opacity:[0,100],zoom:[25,300],fadeWidth:[0,100],fadeStrength:[0,100]};
export const backdropControlDefaults={zoom:100,fadeWidth:0,fadeStrength:100} as const;
export const initial:Layout={zoom:110,panX:0,panY:0,fadeWidth:65,fadeStrength:100};
export const initialMap:Layout={zoom:100,panX:0,panY:0,fadeWidth:68,fadeStrength:100};
export const backdropHorizontalRange=[-300,100] as const;
export const ranges:Record<keyof Layout,[number,number]>={zoom:[75,170],panX:[-48,48],panY:[-85,45],fadeWidth:[0,100],fadeStrength:[0,100]};
export function layoutRange(part:"layout"|"mapLayout",field:keyof Layout):readonly [number,number]{
  return part==="layout"&&field==="panX"?[-300,ranges.panX[1]]:ranges[field];
}
/** Shared factory appearance, independent of backend, origin, and local storage. */
export function defaults(): ArtworkLayout {
  return {
    layout: { zoom: 110, panX: -139, panY: 0, fadeWidth: 0, fadeStrength: 100 },
    mapLayout: { zoom: 118, panX: 0, panY: 0, fadeWidth: 86, fadeStrength: 46 },
    heroBackdrop: { blur: 4, opacity: 53, zoom: 300, fadeWidth: 100, fadeStrength: 100, extendRight: true },
    matchPlacement: { backdrop: { x: -59, y: 1 }, text: { hero: { x: 28, y: 0 } } },
    visibility: { mapArt: false },
  };
}
export function decodePair(raw:string):ArtworkLayout {
  const v=JSON.parse(raw.replace(/^\uFEFF/,""));
  if(!v||v.format!==format||v.revision!==revision||v.scope!=="shared") throw new Error("请选择本编辑器导出的海报方案。");
  function fields(value:unknown,base:Layout,part:"layout"|"mapLayout"):Layout {
    if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error("构图方案格式不正确。");
    const out={...base};
    const o=value as Record<keyof Layout,unknown>;
    for(const k of Object.keys(base) as (keyof Layout)[]){
      const n=o[k]; const [lo,hi]=layoutRange(part,k);
      if(typeof n!=="number"||!Number.isInteger(n)||n<lo||n>hi) throw new Error("方案中的数值超出范围："+k);
      out[k]=n;
    }
    return out;
  }
  const result:ArtworkLayout={layout:fields(v.layout,initial,"layout"),mapLayout:v.mapLayout===undefined?{...initialMap}:fields(v.mapLayout,initialMap,"mapLayout")};
  if(v.heroBackdrop!==undefined){
    const b=v.heroBackdrop;
    if(!b||typeof b!=="object"||Array.isArray(b))throw new Error("海报背景方案格式不正确。");
    for(const k of Object.keys(backdropRanges) as (keyof typeof backdropRanges)[]){
      const [lo,hi]=backdropRanges[k],n=b[k];
      if(k in backdropControlDefaults&&n===undefined)continue;
      if(typeof n!=="number"||!Number.isInteger(n)||n<lo||n>hi)throw new Error("海报背景数值超出范围："+k);
    }
    if(b.extendRight!==undefined&&typeof b.extendRight!=="boolean")throw new Error("右侧柔和延伸只能为开启或关闭。");
    result.heroBackdrop={blur:b.blur,opacity:b.opacity,...(b.zoom===undefined?{}:{zoom:b.zoom}),
      ...(b.fadeWidth===undefined?{}:{fadeWidth:b.fadeWidth}),...(b.fadeStrength===undefined?{}:{fadeStrength:b.fadeStrength}),
      ...(b.extendRight===undefined?{}:{extendRight:b.extendRight})};
  }
  if(v.matchPlacement!==undefined){
    const m=v.matchPlacement;
    if(!m||typeof m!=="object"||Array.isArray(m))throw new Error("条目位置方案格式不正确。");
    const positions:MatchPlacement={};
    const point=(raw:unknown,minX:number):PlacementPoint=>{
      if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("条目坐标格式不正确。");
      const {x,y}=raw as Partial<PlacementPoint>;
      if(typeof x!=="number"||!Number.isInteger(x)||x<minX||x>100||
        typeof y!=="number"||!Number.isInteger(y)||y< -100||y>100)throw new Error("条目位置数值超出范围。");
      return {x,y};
    };
    if(m.backdrop!==undefined)positions.backdrop=point(m.backdrop,backdropHorizontalRange[0]);
    if(m.text!==undefined){
      if(!m.text||typeof m.text!=="object"||Array.isArray(m.text))throw new Error("条目文字位置格式不正确。");
      positions.text={};
      for(const name of textParts)if(m.text[name]!==undefined)positions.text[name]=point(m.text[name],-100);
    }
    result.matchPlacement=positions;
  }
  if(v.visibility!==undefined){
    if(!v.visibility||typeof v.visibility!=="object"||Array.isArray(v.visibility))throw new Error("条目显示选项格式不正确。");
    result.visibility={};
    for(const k of visibilityParts){
      const flag=v.visibility[k];
      if(flag===undefined)continue;
      if(typeof flag!=="boolean")throw new Error("条目显示选项只能为开启或关闭。");
      result.visibility[k]=flag;
    }
  }
  return result;
}
export function decode(raw:string):Layout {return decodePair(raw).layout;}
export function encode(layout:Layout,mapLayout?:Layout,heroBackdrop?:HeroBackdrop,matchPlacement?:MatchPlacement,visibility?:PartVisibility) {
  return JSON.stringify({format,revision,scope:"shared",layout,...(mapLayout?{mapLayout}:{}),...(heroBackdrop?{heroBackdrop}:{}),
    ...(matchPlacement?{matchPlacement}:{}),...(visibility?{visibility}:{})},null,2);
}
export function backdropVariables(p:Readonly<HeroBackdrop>=initialBackdrop):Record<string,string>{
  const width=p.fadeWidth??0,strength=p.fadeStrength??100;
  const mask=width&&strength?`linear-gradient(to right,#000 ${100-width}%,rgb(0 0 0 / ${1-strength/100}) 100%)`:"none";
  return {"--mmp-hero-bg-blur":p.blur+"px","--mmp-hero-bg-alpha":String(p.opacity/100),"--mmp-hero-bg-zoom":String((p.zoom??100)/100),
    "--mmp-hero-bg-mask":mask,"--mmp-hero-bg-mask-layer":mask==="none"?"linear-gradient(#000,#000)":mask};
}
export function readPair():ArtworkLayout {
  try{const saved=localStorage.getItem(key); return saved?decodePair(saved):defaults()}catch{return defaults()}
}
export function read(){return readPair().layout;}
export function variables(p:Layout):Record<string,string>{
  return {"--mmp-frame-w":frame.width+"px","--mmp-frame-h":frame.height+"px","--mmp-z":String(p.zoom/100),
    "--mmp-x":p.panX*frame.width/100+"px","--mmp-y":p.panY*frame.height/100+"px",
    "--mmp-fade-start":(100-p.fadeWidth)+"%","--mmp-left-fade":p.fadeWidth+"%","--mmp-edge-a":String(1-p.fadeStrength/100)};
}
export function mapVariables(p:Layout):Record<string,string>{
  const strength=p.fadeStrength/100, width=p.fadeWidth;
  const alpha=(v:number)=>(1-strength+strength*v).toFixed(7);
  const stop=(v:number)=>(v*width/68).toFixed(6)+"%";
  const mask=!strength||!width?"linear-gradient(#000,#000)":
    "linear-gradient(90deg,rgba(0,0,0,"+alpha(0)+") 0 "+stop(6)+",rgba(0,0,0,"+alpha(.2)+") "+stop(23)+
    ",rgba(0,0,0,"+alpha(2/3)+") "+stop(43)+",#000 "+width+"%)";
  return {"--mmp-map-scale":String(p.zoom/100),"--mmp-map-x":p.panX*frame.width/100+"px",
    "--mmp-map-y":p.panY*frame.height/100+"px","--mmp-map-fade":mask};
}
