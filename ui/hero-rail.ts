/** Percent-based copy placement, evaluated by the browser using the incoming
 * label's own width. Unlike an IO callback this is available on its first paint. */
export function firstPaintHeroX(anchor:number, right:number, percentage:number, sharedWidth?:number, resultLimit?:number) {
  const lo=`${6-anchor}px`,room=`${right-anchor}px`;
  const hi=(size:string)=>`max(${lo}, calc(${room} - ${size}))`;
  const end=hi(sharedWidth===undefined?"100%":`${sharedWidth}px`);
  const p=Math.min(1,Math.abs(percentage)/100);
  const from=`clamp(${lo}, 0px, ${end})`;
  const x=`calc(${1-p} * ${from} + ${p} * ${percentage<0?lo:end})`;
  const fit=sharedWidth===undefined?x:`min(${x}, ${hi("100%")})`;
  // Like the measured rail, a positive move may use the result column's
  // leading whitespace, but may not put the actual label over its text.
  return resultLimit===undefined?fit:`min(${fit}, max(0px, calc(${resultLimit-anchor-8}px - 100%)))`;
}
