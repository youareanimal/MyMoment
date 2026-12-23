export const maskRegions = ["sidebarScrim", "headerScrim", "workspaceScrim", "menuScrim"] as const;
export type MaskRegion = (typeof maskRegions)[number];
export type MaskColors = Partial<Record<MaskRegion, string>>;
export const isMaskColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[\da-f]{6}$/i.test(value);

export function parseMaskColors(raw: unknown): MaskColors | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const result: MaskColors = {};
  for (const key of maskRegions) {
    const value: unknown = (raw as Record<string, unknown>)[key];
    if (isMaskColor(value)) result[key] = value.toLowerCase();
  }
  return Object.keys(result).length ? result : undefined;
}
const rgb = (hex: string) => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
const hex = (channels: number[]) => "#" + channels.map(v => Math.round(v).toString(16).padStart(2,"0")).join("");
const luminance = (channels: number[]) => channels.reduce((sum, c, i) => {
  const x = c / 255;
  return sum + [0.2126,0.7152,0.0722][i]*(x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4);
},0);
const contrast = (a: number, b: number) => (Math.max(a,b)+.05)/(Math.min(a,b)+.05);

/** Colors are read only from the selected bundled/local bitmap. Small pixels
 * vote by quantized color; lift the near-black field's saturated details so a
 * blue or red wallpaper does not yield the same neutral gray overlay. */
export function dominantWallpaperColor(data: ArrayLike<number>): string | undefined {
  const bins = new Map<string,{weight:number;r:number;g:number;b:number}>();
  for(let i=0;i+3<data.length;i+=4){
    const [r,g,b,a]=[data[i],data[i+1],data[i+2],data[i+3]];
    if(a<192)continue;
    const level=Math.max(r,g,b), delta=level-Math.min(r,g,b);
    const weight=(a/255)*(.12+.88*Math.min(1,level/48))*(.3+Math.min(1.3,delta/48));
    const id=[r,g,b].map(v=>v>>5).join(",");
    const entry=bins.get(id)??{weight:0,r:0,g:0,b:0};
    entry.weight+=weight;entry.r+=r*weight;entry.g+=g*weight;entry.b+=b*weight;bins.set(id,entry);
  }
  let best: {weight:number;r:number;g:number;b:number}|undefined;
  for(const entry of bins.values())if(!best||entry.weight>best.weight)best=entry;
  return best&&best.weight>0?hex([best.r,best.g,best.b].map(v=>v/best!.weight)):undefined;
}

export function autoMaskColor(dominant: string | undefined, base: string, ink: string) {
  if(!dominant)return base;
  const tone=rgb(dominant), under=rgb(base), text=luminance(rgb(ink));
  let out=tone.map((v,i)=>v*.57+under[i]*.43);
  const darkContrast=contrast(text,0), lightContrast=contrast(text,1);
  const target=darkContrast>=lightContrast?0:255;
  // Bound the automatic color for the configured foreground without
  // changing its hue unless contrast actually needs it.
  for(let i=0;i<24&&contrast(text,luminance(out))<4.5;i++)
    out=out.map(v=>v*.85+target*.15);
  return hex(out);
}
export function menuMaskInk(mask: string, opacity: number, backdrop: string, preferred: string) {
  const layer=rgb(mask), under=rgb(backdrop);
  const alpha=Math.max(0,Math.min(1,opacity/100));
  const background=luminance(layer.map((v,i)=>v*alpha+under[i]*(1-alpha)));
  const prefer=luminance(rgb(preferred));
  if(contrast(background,prefer)>=4.5)return preferred;
  const dark=contrast(background,0)>=contrast(background,1);
  const neutral=dark?"#10131a":"#f5f7fb";
  return contrast(background,luminance(rgb(neutral)))>=4.5?neutral:dark?"#000000":"#ffffff";
}

/** Mirror the wallpaper's saturation and brightness filters before
 * computing contrast against menu text. Use the actual image tone, not the
 * deliberately darkened color proposed for the overlay. */
export function visibleWallpaperTone(tone: string | undefined, fallback: string, brightness: number) {
  if (!tone) return fallback;
  const channels=rgb(tone);
  const neutral=channels[0]*.213+channels[1]*.715+channels[2]*.072;
  return hex(channels.map(v=>Math.max(0, Math.min(255, (v*.84+neutral*.16)*brightness/100))));
}

/** One shared mask behind the menu and a second on the menu itself, with
 * a softer third layer on hovered/selected rows. CSS source-over alpha. */
export function contextMaskInk(mask: string, opacity: number, backdrop: string, preferred: string, hover = false) {
  const alpha = Math.max(0, Math.min(1,opacity/100));
  return menuMaskInk(mask, 100 * (1 - (1-alpha)**2 * (hover ? .57 : 1)), backdrop, preferred);
}

/** The hovered row adds an accent highlight over the existing mask. Match
 * the CSS compositing so the new brighter hover still has readable text. */
export function contextHoverInk(mask:string, opacity:number, backdrop:string, accent:string, preferred:string) {
  const alpha=Math.max(0,Math.min(1,opacity/100));
  const effective=1-(1-alpha)**2*.57;
  const under=rgb(backdrop), layer=rgb(mask), tint=rgb(accent);
  const composite=layer.map((v,i)=>(v*effective+under[i]*(1-effective))*.72+tint[i]*.28);
  return menuMaskInk(hex(composite),100,backdrop,preferred);
}

/** Accent colors are sampled independently of mask tones. Saturated pixels
 * vote for the wallpaper's strongest hue, even on a mostly dark wallpaper. */
export function wallpaperAccent(data: ArrayLike<number>, base: string): string | undefined {
  const bins = Array.from({length:12},()=>({weight:0,r:0,g:0,b:0}));
  let colors=0;
  for(let i=0;i+3<data.length;i+=4){
    const [r,g,b,a]=[data[i],data[i+1],data[i+2],data[i+3]];
    const max=Math.max(r,g,b), min=Math.min(r,g,b), chroma=max-min;
    if(a<192||max<28||chroma<16||chroma/max<.24)continue;
    colors++;
    const hue=(max===r?(g-b)/chroma:max===g?(b-r)/chroma+2:(r-g)/chroma+4)*60;
    const index=Math.round(((hue+360)%360)/30)%12;
    const weight=Math.sqrt(chroma)*Math.sqrt(max)*(a/255);
    const entry=bins[index];
    entry.weight+=weight;entry.r+=r*weight;entry.g+=g*weight;entry.b+=b*weight;
  }
  // A lone saturated pixel in a gray photo isn't a representative theme.
  if(colors<Math.max(2,Math.ceil(data.length/4*.012)))return;
  const pick=bins.reduce((best,next)=>best.weight>=next.weight?best:next);
  if(!pick.weight)return;
  let out=[pick.r,pick.g,pick.b].map(v=>v/pick.weight);
  const reference=luminance(rgb(base));
  const brighten=contrast(reference,1)>=contrast(reference,0);
  // Raise/lower value first, keeping the sampled hue and saturation. Only
  // move toward a neutral when a hue at its channel limit still cannot reach
  // usable contrast; adding white immediately turns a dark blue/red gray.
  for(let i=0;i<32&&contrast(reference,luminance(out))<4.15;i++){
    const max=Math.max(...out);
    if(brighten && max<254){
      const gain=Math.min(255/max,1.13);
      out=out.map(c=>c*gain);
    }else{
      const target=brighten?255:0;
      out=out.map(c=>c*.9+target*.1);
    }
  }
  return hex(out);
}
