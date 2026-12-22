export type Size = { width: number; height: number };

/** Anchor the top-left during a grip drag. Even tiny host windows win over ideal minima. */
export function windowSizeAt(request: Size, origin: {x:number; y:number}, viewport: Size): Size {
  const inset = viewport.width <= 520 ? 6 : 12;
  const fit = (wanted: number, start: number, extent: number, minimum: number) => {
    const max = Math.max(1, Math.floor(extent - Math.max(inset, start) - inset));
    return Math.min(max, Math.max(minimum, Math.round(wanted)));
  };
  return {width:fit(request.width, origin.x, viewport.width, 360),
    height:fit(request.height, origin.y, viewport.height, 250)};
}

export const playerSizeKey="mymoment.preview.size.v1";
export function readSize(raw:string|null):Size|undefined {
  if(!raw)return;try{const v=JSON.parse(raw);if(v && [v.width,v.height].every(n=>Number.isFinite(n)&&Number.isInteger(n)&&n>0&&n<=32768))
    return {width:v.width,height:v.height};}catch{/* Old or invalid value: keep the normal CSS default. */}
}
export function savedPlayerSize():Size|undefined {try{return readSize(localStorage.getItem(playerSizeKey));}catch{return undefined}}
export function savePlayerSize(v:Size){try{localStorage.setItem(playerSizeKey,JSON.stringify(v))}catch{/* WebView storage can be read only. */}}
