import {useId,useState} from "react";
import {Button} from "./components";
import {bannerTimeline,slotTiming,spatialControls,spatialEase,warpTime,timingDefaults,timingLimits,timingKeys,validTiming,type BannerTiming} from "./banner-timeline";
import "./banner-timing-editor.css";

const labels:Record<keyof BannerTiming,[string,string]> = {
  stretch:["少量横幅放慢","少于 10 张时整批放慢，单张时长与间隔共同变化。"],
  step:["横幅接力间隔","虚拟时间轴上的基础启动间隔。"],
  duration:["单张基准时长","经过同一时间曲线转换为实际时长。"],
  accel:["中段提速","增大时，中间横幅的接力节奏更紧凑。"],
  tail:["尾段放缓","增大时，最后几个横幅更从容。"],
  variation:["逐张速度差异","0% 使用相同位移曲线，100% 保留首、中、尾变化。"],
};
const percent=(k:keyof BannerTiming)=>k!=="step"&&k!=="duration";
export function BannerTimingEditor({timing,onChange,onReplay,enabled}:{timing:BannerTiming;onChange:(v:BannerTiming)=>void;onReplay:()=>void;enabled:boolean}){
  const id=useId(),[count,setCount]=useState(6),[view,setView]=useState<"shape"|"progress"|"speed">("shape"),[which,setWhich]=useState(0),[notice,setNotice]=useState(""),[data,setData]=useState("");
  const plan=bannerTimeline(count,timing);
  const slots=[0,Math.floor((plan.slots-1)/2),plan.slots-1];
  const index=slots[which],t=slotTiming(Math.ceil(index*plan.count/plan.slots),plan);
  const points=Array.from({length:101},(_,i)=>i/100);
  const shape=(slot:number)=>{const t=slotTiming(Math.ceil(slot*plan.count/plan.slots),plan),c=spatialControls(slot,plan);return points.map(u=>[(warpTime(t.virtualStart+u*timing.duration,plan)-t.realStart)/t.duration,spatialEase(u,c)])};
  const path=(pts:number[][])=>pts.map(([x,y],i)=>(i?"L":"M")+(34+x*268).toFixed(2)+" "+(104-y*88).toFixed(2)).join(" ");
  const speed=points.map(u=>{const a=Math.max(0,u-.002),b=Math.min(1,u+.002);return [warpTime(u*plan.total,plan)/plan.realTotal,(b-a)*plan.realTotal/(warpTime(b*plan.total,plan)-warpTime(a*plan.total,plan))]});
  const maxSpeed=Math.max(1,...speed.map(v=>v[1]));
  const copy=async()=>{const value=JSON.stringify({v:28,params:timing},null,2);setData(value);try{await navigator.clipboard.writeText(value);setNotice("参数已复制")}catch{setNotice("参数已显示，可手动复制")}};
  const take=()=>{try{const parsed=JSON.parse(data);if(!parsed||parsed.v!==28||!validTiming(parsed.params))throw Error();onChange(parsed.params);setNotice("已导入参数")}catch{setNotice("请输入 v28 曲线参数 JSON")}};
  return <section className="mmBannerTiming" aria-label="横幅动画曲线">
    <h2>横幅动画曲线</h2><p>调整后用于真实游戏切换。全程共享非线性时间轴，多条时最多 24 个启动时间槽。</p>
    <div className="mmTimingChoices" aria-label="曲线计算张数">{[6,10,15,24,30,50,100].map(n=><button key={n} type="button" aria-pressed={count===n} onClick={()=>setCount(n)}>{n} 张</button>)}</div>
    <div className="mmTimingChoices" aria-label="曲线图类型">{([["shape","单张位移"],["progress","整体进度"],["speed","瞬时速度"]] as const).map(([v,label])=><button key={v} type="button" aria-pressed={view===v} onClick={()=>setView(v)}>{label}</button>)}</div>
    <div className="mmTimingPlot">
      <svg viewBox="0 0 320 132" role="img" aria-label={view==="shape"?"单条横幅位移和时间曲线":view==="progress"?"整体进度与时间曲线":"整体瞬时速度曲线"}>
        {[16,60,104].map(y=><line key={y} x1="34" x2="302" y1={y} y2={y} stroke="currentColor" opacity=".16"/>)}
        <text x="4" y="20">{view==="speed"?maxSpeed.toFixed(1)+"×":"100%"}</text><text x="16" y="108">0</text>
        <text x="34" y="124">0</text><text x="302" y="124" textAnchor="end">{Math.round(view==="shape"?t.duration:plan.realTotal)}ms</text>
        {view==="shape"?slots.map((slot,i)=><path key={i} d={path(shape(slot))} fill="none" opacity={i===which?1:.35} stroke={i===which?"var(--mm-text-accent,var(--accent))":"currentColor"} strokeWidth={i===which?2.4:1.2}/>)
        :<path d={path(view==="progress"?points.map(u=>[warpTime(u*plan.total,plan)/plan.realTotal,u]):speed.map(([x,y])=>[x,y/maxSpeed]))} fill="none" stroke="var(--mm-text-accent,var(--accent))" strokeWidth="2.4"/>}
      </svg>
      <p>{count} 张 · {plan.slots} 个启动时间槽 · {Math.round(plan.realTotal)}ms（不含切换前置时间）</p>
      {view==="shape"&&<><div className="mmTimingChoices">{["首张","中间","末张"].map((label,i)=><button key={label} type="button" aria-pressed={which===i} onClick={()=>setWhich(i)}>{label}</button>)}</div><p>启动 {Math.round(t.realStart)}ms · 播放 {Math.round(t.duration)}ms · Bézier ({spatialControls(index,plan).map(v=>v.toFixed(2)).join(", ")})</p></>}
    </div>
    {timingKeys.map(k=>{const [lo,hi,step]=timingLimits[k],factor=percent(k)?100:1;return <div className="mmTimingField mm-appearance-range" key={k}><label htmlFor={id+k}>{labels[k][0]}</label><output htmlFor={id+k}>{Math.round(timing[k]*factor)}{percent(k)?"%":"ms"}</output><input id={id+k} type="range" min={lo*factor} max={hi*factor} step={step*factor} value={timing[k]*factor} aria-valuetext={Math.round(timing[k]*factor)+(percent(k)?"%":"ms")} onChange={e=>onChange({...timing,[k]:Number(e.currentTarget.value)/factor})}/><small>{labels[k][1]}</small></div>})}
    <div className="mmTimingActions"><Button disabled={!enabled} onClick={onReplay}>在录像库重播</Button><Button onClick={()=>{onChange({...timingDefaults});setNotice("已恢复默认曲线")}}>恢复默认</Button><Button onClick={()=>void copy()}>复制参数</Button></div>
    <label htmlFor={id+"params"}>导入或导出曲线参数</label><textarea id={id+"params"} value={data} onChange={e=>setData(e.currentTarget.value)} rows={3} placeholder="粘贴 v28 参数 JSON"/><Button onClick={take}>应用参数</Button><p role="status">{notice}</p>
  </section>
}
