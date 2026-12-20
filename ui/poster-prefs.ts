// The isolated editor and client share v1 JSON. New layout fields remain optional in older exports.
export const format="mymoment-poster-layout";
export const revision=1;
export const key="mymoment.shared-hero-poster.v1";
export const frame={width:240,height:102} as const;
export type FadeDirection="right"|"left"|"down"|"up"|"angle";
export type FadeSettings={minOpacity:number,start:number,end:number,angle:number,direction:FadeDirection,reverse:boolean};
export type Layout={zoom:number,panX:number,panY:number,fadeWidth:number,fadeStrength:number,fade?:FadeSettings};
export type HeroBackdrop={blur:number,opacity:number,zoom?:number,fadeWidth?:number,fadeStrength?:number,extendRight?:boolean,fade?:FadeSettings,ambientCopiesSpacing?:number};
export const textParts=["hero","result","time","map"] as const;
export type TextPart=(typeof textParts)[number];
export type PlacementPoint={x:number,y:number};
export type TextPlacement=Partial<Record<TextPart,PlacementPoint>>;
export type MatchPlacement={backdrop?:PlacementPoint,text?:TextPlacement,sharedTextRails?:boolean};
export const visibilityParts=["poster","backdrop","mapArt",...textParts] as const;
export type VisibilityPart=(typeof visibilityParts)[number];
export type PartVisibility=Partial<Record<VisibilityPart,boolean>>;
export type ArtworkLayout={layout:Layout,mapLayout:Layout,heroBackdrop?:HeroBackdrop,matchPlacement?:MatchPlacement,visibility?:PartVisibility};
export const originPoint:Readonly<PlacementPoint>={x:0,y:0};
export const isMoved=(p?:PlacementPoint)=>!!(p&&(p.x!==0||p.y!==0));
const clamp=(n:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,n));
export const fadeDirectionAngles:Record<FadeDirection,number>={right:90,left:270,down:180,up:0,angle:90};
export const fadeDirectionLabels:Record<FadeDirection,string>={right:"右",left:"左",down:"下",up:"上",angle:"自定义角度"};
export const fadeDefaults:FadeSettings={minOpacity:0,start:35,end:100,angle:90,direction:"right",reverse:false};
export const ambientCopiesSpacingRange=[0,100] as const;
export const ambientCopiesSpacingDefault=22;
export function fadeFromLegacy(width=0,strength=100):FadeSettings{
  const w=clamp(Math.round(width),0,100);
  return {minOpacity:clamp(100-Math.round(strength),0,100),start:w?clamp(100-w,0,99):100,end:100,angle:90,direction:"right",reverse:false};
}
export function fadeSettings(value:{fadeWidth?:number;fadeStrength?:number;fade?:FadeSettings}):FadeSettings{
  const base=value.fade??fadeFromLegacy(value.fadeWidth??0,value.fadeStrength??100);
  const direction=Object.prototype.hasOwnProperty.call(fadeDirectionAngles,base.direction)?base.direction:"right";
  const start=clamp(Math.round(base.start),0,100), end=clamp(Math.round(base.end),start,100);
  return {minOpacity:clamp(Math.round(base.minOpacity),0,100),start,end,angle:clamp(Math.round(base.angle),0,360),direction,reverse:base.reverse===true};
}
export function withFadeSettings<T extends {fade?:FadeSettings}>(value:T,fade:FadeSettings):T{return {...value,fade:fadeSettings({fade})};}
export function fadeMask(value:FadeSettings):string{
  const f=fadeSettings({fade:value});
  if(f.end<=f.start)return "linear-gradient(#000,#000)";
  const angle=((f.direction==="angle"?f.angle:fadeDirectionAngles[f.direction])+(f.reverse?180:0))%360;
  const a=(f.minOpacity/100).toFixed(4);
  return "linear-gradient("+angle+"deg,#000 0%,#000 "+f.start+"%,rgb(0 0 0 / "+a+") "+f.end+"%,rgb(0 0 0 / "+a+") 100%)";
}
function parseFade(raw:unknown):FadeSettings|undefined{
  if(raw===undefined)return undefined;
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("渐隐设置格式不正确");
  const f=raw as Partial<FadeSettings>;
  if([f.minOpacity,f.start,f.end,f.angle].some(n=>typeof n!=="number"||!Number.isInteger(n)))throw new Error("渐隐数值必须是整数");
  if(f.minOpacity!<0||f.minOpacity!>100||f.start!<0||f.start!>100||f.end!<0||f.end!>100||f.end!<f.start!||f.angle!<0||f.angle!>360)throw new Error("渐隐参数超出范围");
  const direction=f.direction as FadeDirection;
  if(!Object.prototype.hasOwnProperty.call(fadeDirectionAngles,direction)||typeof f.reverse!=="boolean")throw new Error("invalid fade direction");
  return {minOpacity:f.minOpacity!,start:f.start!,end:f.end!,angle:f.angle!,direction,reverse:f.reverse!};
}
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
export const backdropRanges:Record<"blur"|"opacity"|"zoom"|"fadeWidth"|"fadeStrength"|"ambientCopiesSpacing",[number,number]>={blur:[0,24],opacity:[0,100],zoom:[25,500],fadeWidth:[0,100],fadeStrength:[0,100],ambientCopiesSpacing:[...ambientCopiesSpacingRange]};
export const backdropControlDefaults={zoom:100,fadeWidth:0,fadeStrength:100} as const;
export const initial:Layout={zoom:110,panX:0,panY:0,fadeWidth:65,fadeStrength:100};
export const initialMap:Layout={zoom:100,panX:0,panY:0,fadeWidth:68,fadeStrength:100};
export const backdropHorizontalRange=[-300,100] as const;
export const ranges:Record<Exclude<keyof Layout,"fade">,[number,number]>={zoom:[75,170],panX:[-48,48],panY:[-85,45],fadeWidth:[0,100],fadeStrength:[0,100]};
export function layoutRange(part:"layout"|"mapLayout",field:Exclude<keyof Layout,"fade">):readonly [number,number]{
  return part==="layout"&&field==="panX"?[-300,ranges.panX[1]]:ranges[field];
}
/** Shared factory appearance, independent of backend, origin, and local storage. */
export function defaults(): ArtworkLayout {
  return {
    layout: { zoom: 110, panX: -139, panY: 0, fadeWidth: 0, fadeStrength: 100 },
    mapLayout: { zoom: 118, panX: 0, panY: 0, fadeWidth: 86, fadeStrength: 46 },
    heroBackdrop: { blur: 4, opacity: 53, zoom: 300, fadeWidth: 100, fadeStrength: 100, extendRight: true, ambientCopiesSpacing: ambientCopiesSpacingDefault },
    matchPlacement: { backdrop: { x: -59, y: 1 }, text: { hero: { x: 28, y: 0 } }, sharedTextRails: true },
    visibility: { mapArt: false },
  };
}
export function decodePair(raw:string):ArtworkLayout {
  const v=JSON.parse(raw.replace(/^\uFEFF/,""));
  if(!v||v.format!==format||v.revision!==revision||v.scope!=="shared") throw new Error("请选择本编辑器导出的海报方案。");
  function fields(value:unknown,base:Layout,part:"layout"|"mapLayout"):Layout {
    if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error("构图方案格式不正确。");
    const out={...base};
    const o=value as Record<string,unknown>;
    for(const k of Object.keys(base) as Exclude<keyof Layout,"fade">[]){
      const n=o[k]; const [lo,hi]=layoutRange(part,k);
      if(typeof n!=="number"||!Number.isInteger(n)||n<lo||n>hi) throw new Error("方案中的数值超出范围："+k);
      out[k]=n;
    }
    const fade=parseFade(o.fade);
    return fade?{...out,fade}:out;
  }
  const result:ArtworkLayout={layout:fields(v.layout,initial,"layout"),mapLayout:v.mapLayout===undefined?{...initialMap}:fields(v.mapLayout,initialMap,"mapLayout")};
  if(v.heroBackdrop!==undefined){
    const b=v.heroBackdrop;
    if(!b||typeof b!=="object"||Array.isArray(b))throw new Error("海报背景方案格式不正确。");
    for(const k of Object.keys(backdropRanges) as (keyof typeof backdropRanges)[]){
      const [lo,hi]=backdropRanges[k],n=b[k];
      if((k in backdropControlDefaults || k==="ambientCopiesSpacing")&&n===undefined)continue;
      if(typeof n!=="number"||!Number.isInteger(n)||n<lo||n>hi)throw new Error("海报背景数值超出范围："+k);
    }
    if(b.extendRight!==undefined&&typeof b.extendRight!=="boolean")throw new Error("invalid extendRight");
    const fade=parseFade(b.fade);
    const spacing=b.ambientCopiesSpacing===undefined?undefined:b.ambientCopiesSpacing;
    if(spacing!==undefined&&(!Number.isInteger(spacing)||spacing<ambientCopiesSpacingRange[0]||spacing>ambientCopiesSpacingRange[1]))throw new Error("ambient spacing out of range");
    result.heroBackdrop={blur:b.blur,opacity:b.opacity,...(b.zoom===undefined?{}:{zoom:b.zoom}),
      ...(b.fadeWidth===undefined?{}:{fadeWidth:b.fadeWidth}),...(b.fadeStrength===undefined?{}:{fadeStrength:b.fadeStrength}),
      ...(b.extendRight===undefined?{}:{extendRight:b.extendRight}),...(fade?{fade}:{}),...(spacing===undefined?{}:{ambientCopiesSpacing:spacing})};  }
  if(v.matchPlacement!==undefined){
    const m=v.matchPlacement;
    if(!m||typeof m!=="object"||Array.isArray(m))throw new Error("条目位置方案格式不正确。");
    const positions:MatchPlacement={};
    // Older hand-placed layouts retain their original coordinate system.
    if(m.sharedTextRails!==undefined){
      if(typeof m.sharedTextRails!=="boolean")throw new Error("条目文字锚点格式不正确。");
      positions.sharedTextRails=m.sharedTextRails;
    }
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
  const legacy=width&&strength?"linear-gradient(to right,#000 "+(100-width)+"%,rgb(0 0 0 / "+(1-strength/100)+") 100%)":"none";
  const mask=p.fade?fadeMask(p.fade):legacy;
  return {"--mmp-hero-bg-blur":p.blur+"px","--mmp-hero-bg-alpha":String(p.opacity/100),"--mmp-hero-bg-zoom":String((p.zoom??100)/100),
    "--mmp-hero-bg-mask":mask,"--mmp-hero-bg-mask-layer":mask==="none"?"linear-gradient(#000,#000)":mask,
    "--mmp-ambient-copy-gap":String(p.ambientCopiesSpacing??ambientCopiesSpacingDefault)};
}
export function readPair():ArtworkLayout {
  try{const saved=localStorage.getItem(key); return saved?decodePair(saved):defaults()}catch{return defaults()}
}
export function read(){return readPair().layout;}
export function variables(p:Layout):Record<string,string>{
  const fade=p.fade?fadeMask(p.fade):"";
  return {"--mmp-frame-w":frame.width+"px","--mmp-frame-h":frame.height+"px","--mmp-z":String(p.zoom/100),
    "--mmp-x":p.panX*frame.width/100+"px","--mmp-y":p.panY*frame.height/100+"px",
    "--mmp-fade-start":(100-p.fadeWidth)+"%","--mmp-left-fade":p.fadeWidth+"%","--mmp-edge-a":String(1-p.fadeStrength/100),
    ...(fade?{"--mmp-profile-hero-user-mask":fade}: {})};
}
export function mapVariables(p:Layout):Record<string,string>{
  const strength=p.fadeStrength/100, width=p.fadeWidth;
  const alpha=(v:number)=>(1-strength+strength*v).toFixed(7);
  const stop=(v:number)=>(v*width/68).toFixed(6)+"%";
  const mask=p.fade?fadeMask(p.fade):(!strength||!width?"linear-gradient(#000,#000)":
    "linear-gradient(90deg,rgba(0,0,0,"+alpha(0)+") 0 "+stop(6)+",rgba(0,0,0,"+alpha(.2)+") "+stop(23)+
    ",rgba(0,0,0,"+alpha(2/3)+") "+stop(43)+",#000 "+width+"%)");
  return {"--mmp-map-scale":String(p.zoom/100),"--mmp-map-x":p.panX*frame.width/100+"px",
    "--mmp-map-y":p.panY*frame.height/100+"px","--mmp-map-fade":mask};
}

/** Store only foreground and its ambient layer per game. Map/text are shared. */
/text are shared. */
export const posterProfileKey = "mymoment.hero-poster.by-game.v3";
export const posterGames = ["lol", "val"] as const;
export type PosterGame = (typeof posterGames)[number];
type ArtFlags = Pick<PartVisibility, "poster" | "backdrop">;
type SharedFlags = Omit<PartVisibility, keyof ArtFlags>;
export type GamePoster = {
  layout: Layout;
  heroBackdrop?: HeroBackdrop;
  position?: PlacementPoint;
  visibility?: ArtFlags;
};
export type SharedPoster = {
  mapLayout: Layout;
  text?: TextPlacement;
  sharedTextRails?: boolean;
  visibility?: SharedFlags;
};
export type PosterProfiles = { games: Record<PosterGame, GamePoster>; shared: SharedPoster };

function fieldsForArt(p: ArtworkLayout): GamePoster {
  const {poster, backdrop} = p.visibility ?? {};
  return {
    layout: {...p.layout},
    ...(p.heroBackdrop ? {heroBackdrop:{...p.heroBackdrop}} : {}),
    ...(p.matchPlacement?.backdrop ? {position:{...p.matchPlacement.backdrop}} : {}),
    ...(poster === undefined && backdrop === undefined ? {} : {
      visibility: {...(poster !== undefined ? {poster} : {}), ...(backdrop !== undefined ? {backdrop} : {})},
    }),
  };
}
function fieldsForShared(p: ArtworkLayout): SharedPoster {
  const {poster: _poster, backdrop: _backdrop, ...visibility} = p.visibility ?? {};
  return {
    mapLayout: {...p.mapLayout},
    ...(p.matchPlacement?.text ? {text:{...p.matchPlacement.text}} : {}),
    ...(p.matchPlacement?.sharedTextRails !== undefined ? {sharedTextRails:p.matchPlacement.sharedTextRails} : {}),
    ...(Object.keys(visibility).length ? {visibility} : {}),
  };
}
export function migratePosterProfiles(p: ArtworkLayout): PosterProfiles {
  // Separate copies, even when both games originally used the exact same values.
  return { games:{lol:fieldsForArt(p),val:fieldsForArt(p)}, shared:fieldsForShared(p) };
}
export const defaultPosterProfiles = () => {
  const profiles = migratePosterProfiles(defaults());
  return {
    ...profiles,
    games: {
      ...profiles.games,
      val: {
        ...profiles.games.val,
        visibility: { ...profiles.games.val.visibility, backdrop: true },
        layout: {
          zoom: 170,
          panX: -139,
          panY: -29,
          fadeWidth: 0,
          fadeStrength: 100,
          fade: {
            minOpacity: 0,
            start: 100,
            end: 100,
            angle: 90,
            direction: "right" as const,
            reverse: false,
          },
        },
      },
    },
  };
};
export function posterFor(p: PosterProfiles, game: PosterGame): ArtworkLayout {
  const art=p.games[game], shared=p.shared;
  const matchPlacement={
    ...(art.position ? {backdrop:art.position} : {}),
    ...(shared.text ? {text:shared.text} : {}),
    ...(shared.sharedTextRails !== undefined ? {sharedTextRails:shared.sharedTextRails} : {}),
  };
  const visibility={...shared.visibility,...art.visibility};
  return {
    layout:art.layout, mapLayout:shared.mapLayout,
    ...(art.heroBackdrop ? {heroBackdrop:{...art.heroBackdrop,...(game==="val"&&art.heroBackdrop.ambientCopiesSpacing===undefined?{ambientCopiesSpacing:ambientCopiesSpacingDefault}: {})}} : {}),
    ...(Object.keys(matchPlacement).length ? {matchPlacement} : {}),
    ...(Object.keys(visibility).length ? {visibility} : {}),
  };
}
export function updatePosterProfile(p: PosterProfiles, game: PosterGame, next: ArtworkLayout): PosterProfiles {
  return {games:{...p.games,[game]:fieldsForArt(next)},shared:fieldsForShared(next)};
}
export function backdropShown(game: PosterGame, p: ArtworkLayout) {
  const mode=backdropMode(p);
  return mode==="custom" || (mode==="original" && game==="lol");
}
export const encodePosterProfiles = (p: PosterProfiles) =>
  JSON.stringify({format,revision:3,scope:"per-game-art",shared:p.shared,games:p.games},null,2);
const asRecord = (v: unknown): Record<string,unknown> | undefined =>
  v && typeof v==="object" && !Array.isArray(v) ? v as Record<string,unknown> : undefined;

export function decodePosterProfiles(raw: string): PosterProfiles {
  const v=asRecord(JSON.parse(raw.replace(/^\uFEFF/,"")));
  if(v?.format===format && v.revision===1) return migratePosterProfiles(decodePair(raw));
  const shared=asRecord(v?.shared), games=asRecord(v?.games);
  const lol=asRecord(games?.lol), val=asRecord(games?.val);
  if(v?.format!==format || (v.revision!==2&&v.revision!==3) || v.scope!=="per-game-art" || !shared || !lol || !val || !shared.mapLayout)
    throw new Error("请选择 MyMoment 导出的构图 JSON。");
  const flags=(input:unknown, allowed:readonly VisibilityPart[])=>{
    if(input===undefined)return {};
    const row=asRecord(input);
    if(!row||Object.keys(row).some(k=>!allowed.includes(k as VisibilityPart)||typeof row[k]!=="boolean"))
      throw new Error("构图显示选项格式不正确。");
    return row;
  };
  const sharedVisibility=flags(shared.visibility,["mapArt",...textParts]);
  function checked(art:Record<string,unknown>) {
    const artVisibility=flags(art.visibility,["poster","backdrop"]);
    // Reuse the existing numeric validation and optional legacy defaults.
    return decodePair(JSON.stringify({
      format,revision,scope:"shared",layout:art.layout,mapLayout:shared!.mapLayout,
      heroBackdrop:art.heroBackdrop,
      matchPlacement:{backdrop:art.position,text:shared!.text,sharedTextRails:shared!.sharedTextRails},
      visibility:{...sharedVisibility,...artVisibility},
    }));
  }
  const l=checked(lol), r=checked(val);
  return {games:{lol:fieldsForArt(l),val:fieldsForArt(r)},shared:fieldsForShared(l)};
}

export function readPosterProfiles(storage?: Pick<Storage,"getItem">): PosterProfiles {
  try {
    const source=storage??localStorage;
    // Ignore the abandoned live trial’s v2 storage key; it must not outrank the original layout.
    const saved=source.getItem(posterProfileKey);
    if(saved) { try { return decodePosterProfiles(saved); } catch { /* Don't discard a valid original preset. */ } }
    const previous=source.getItem(key);
    if(previous)return decodePosterProfiles(previous);
  } catch { /* Storage can be disabled. */ }
  return defaultPosterProfiles();
}
