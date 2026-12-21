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
