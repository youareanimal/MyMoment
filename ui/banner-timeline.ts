// Shared virtual clock for issuance and each banner's motion. The preview v28
// defaults are independent of screen refresh rate; WAAPI samples the browser's
// document timeline. Keep this module pure so the editor and tests use it too.
export type BannerTiming = {stretch:number;step:number;duration:number;accel:number;tail:number;variation:number};
export const timingDefaults:Readonly<BannerTiming> = Object.freeze({stretch:.20,step:95,duration:540,accel:.35,tail:.10,variation:1});
export const timingLimits = Object.freeze({stretch:[0,.8,.01],step:[45,175,1],duration:[280,950,5],accel:[0,.65,.01],tail:[0,.7,.01],variation:[0,1.15,.01]} satisfies Record<keyof BannerTiming,number[]>);
export const timingKeys=Object.keys(timingDefaults) as (keyof BannerTiming)[];
export const maxBannerSlots=24;
// Import is deliberately stricter than migration of an old preference:
// malformed or partial files must not silently overwrite the current curve.
export function validTiming(input:unknown):input is BannerTiming{
  if(!input||typeof input!=="object"||Array.isArray(input))return false;
  return timingKeys.every(k=>{
    const v=(input as Partial<BannerTiming>)[k],[lo,hi]=timingLimits[k];
    return typeof v==="number"&&Number.isFinite(v)&&v>=lo&&v<=hi;
  });
}
export function parseTiming(input:unknown):BannerTiming {
  const next={...timingDefaults};
  for(const k of timingKeys){
    const v=input && typeof input==="object" ? (input as Partial<BannerTiming>)[k]:undefined;
    const [lo,hi]=timingLimits[k];
    if(typeof v==="number" && Number.isFinite(v))next[k]=Math.max(lo,Math.min(hi,v));
  }
  return next;
}
export type BannerPlan=ReturnType<typeof bannerTimeline>;
export function bannerTimeline(count:number,config:BannerTiming=timingDefaults){
  count=Math.max(1,Math.floor(count)||1);
  const cfg=parseTiming(config),slots=Math.min(count,maxBannerSlots),total=(slots-1)*cfg.step+cfg.duration;
  const pivot=Math.max(.35,(slots-1)*cfg.step/total),stretch=1+cfg.stretch*Math.max(0,Math.min(1.5,(10-count)/4));
  return {cfg,count,slots,total,pivot,stretch,realTotal:total*stretch,norm:1-cfg.accel*pivot/2+cfg.tail/3};
}
export function warpTime(virtual:number,plan:BannerPlan){
  const u=Math.max(0,Math.min(1,virtual/plan.total));
  if(u===0)return 0;if(u===1)return plan.realTotal;
  const q=Math.min(u,plan.pivot);
  return plan.stretch*plan.total*(u-plan.cfg.accel*(q/2-plan.pivot*Math.sin(2*Math.PI*q/plan.pivot)/(4*Math.PI))+plan.cfg.tail*u*u*u/3)/plan.norm;
}
export function slotTiming(index:number,plan:BannerPlan){
  const slot=Math.min(plan.slots-1,Math.floor(Math.max(0,index)*plan.slots/plan.count));
  const virtualStart=slot*plan.cfg.step,realStart=warpTime(virtualStart,plan),realEnd=warpTime(virtualStart+plan.cfg.duration,plan);
  return {slot,virtualStart,realStart,realEnd,duration:realEnd-realStart};
}
type Control=[number,number,number,number];
const base:Control=[.24,.67,.33,1];
const cubic=(t:number,a:number,b:number)=>3*(1-t)**2*t*a+3*(1-t)*t*t*b+t*t*t;
export function spatialControls(slot:number,plan:BannerPlan):Control{
  if(plan.slots<=1)return [...base];
  const p=slot/(plan.slots-1),k=Math.sin(Math.PI*p)**2;
  const control:Control=[.36-.12*k-.06*p,.10+.56*k+.24*p,.64-.26*k-.13*p,1];
  return control.map((v,i)=>Math.max(.005,Math.min(1,base[i]+plan.cfg.variation*(v-base[i])))) as Control;
}
function invert(value:number,a:number,b:number){
  let lo=0,hi=1;
  for(let i=0;i<25;i++){const t=(lo+hi)/2;if(cubic(t,a,b)<value)lo=t;else hi=t}
  return (lo+hi)/2;
}
export function spatialEase(phase:number,control:Control){
  if(phase<=0)return 0;if(phase>=1)return 1;
  return cubic(invert(phase,control[0],control[2]),control[1],control[3]);
}
export type BannerCard="blinds"|"rise"|"slide"|"scale"|"fly";
export function bannerFrames(style:BannerCard,game:"lol"|"val",gap:number,plan:BannerPlan,index:number):Keyframe[]{
  const t=slotTiming(index,plan),control=spatialControls(t.slot,plan);
  const samples=Array.from({length:33},(_,i)=>({phase:i/32,visual:spatialEase(i/32,control)}));
  if(style==="blinds"){
    const bend=cubic(invert(.09,control[1],control[3]),control[0],control[2]);
    samples.push({phase:bend,visual:.09});samples.sort((a,b)=>a.phase-b.phase);
  }
  return samples.map(({phase,visual})=>{
    const offset=phase===0?0:phase===1?1:(warpTime(t.virtualStart+plan.cfg.duration*phase,plan)-t.realStart)/t.duration;
    const keep=1-visual;
    let transform:string,opacity=visual;
    if(style==="blinds"){transform="perspective(850px) rotateX("+(visual<=.09?88-8*visual/.09:80*(1-visual)/.91)+"deg)";opacity=Math.min(1,visual/.09);}
    else if(style==="fly")transform="translateX(calc(-"+100*keep+"% - "+gap*keep+"px))";
    else if(style==="rise")transform="translateY("+18*keep+"px)";
    else if(style==="slide")transform="translateX("+(game==="lol"?30:-30)*keep+"px)";
    else transform="scale("+(.94+.06*visual)+")";
    return {offset,transform,opacity};
  });
}
