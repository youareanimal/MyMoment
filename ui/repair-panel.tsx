import { useEffect, useState } from "react";
import { Button } from "./components";
import { call, size } from "./model";

export type RepairItem = { id:number; name:string; status:"success"|"failed"|"skipped"; detail:string; replaced?:boolean; imported?:boolean };
export type RepairReport = { message:string; items:RepairItem[] };
export type RepairProgress = {
  stage:string; received:number; total:number; current:number; count:number;
  name:string; completed:RepairItem[];
};
type EngineInfo = { name:string; build:string; installed:boolean; cacheInstalled:boolean; source:"cached"|"external"|"unverified"|"missing"; size:number; location:string };
const stages: Record<string,string> = {
  engine:"正在检查修复引擎", download:"正在下载 untrunc", "verify-engine":"正在核对引擎 SHA-256",
  "extract-engine":"正在准备修复引擎", copy:"正在建立安全副本", repair:"正在重建 MP4 媒体索引",
  validate:"正在检查媒体结构和视频帧", export:"正在另存修复结果",
};
export function repairProgressLabel(value:RepairProgress):string {
  const label=stages[value.stage]??"正在准备录像修复";
  const bytes=value.stage==="download"&&value.total>0? ` · ${size(value.received)} / ${size(value.total)}`:"";
  return `${value.current>0?`${value.current}/${value.count} · `:""}${label}${bytes}`;
}

export function RepairResults({ report, selected, toggle, preview, busy=false }: {
  report:RepairReport; selected?:Set<number>; toggle?:(id:number)=>void;
  preview?:(id:number)=>void; busy?:boolean;
}) {
  const labels={success:"已导出",failed:"失败",skipped:"跳过"} as const;
  return <div className="repairResults" style={{maxHeight:"50vh",overflowY:"auto"}}>
    <p>{report.message}</p>
    {report.items.map(item=><div key={item.id} className="settingRow" style={{alignItems:"start"}}>
      {toggle&&item.status==="success"&&!item.replaced&&<input type="checkbox" aria-label={"选择 "+item.name}
        checked={selected?.has(item.id)??false} disabled={busy} onChange={()=>toggle(item.id)}/>}
      <strong>{item.replaced?"已替换":item.imported?"已收录":labels[item.status]}</strong><div className="flex-1" style={{overflowWrap:"anywhere"}}>
        <b>{item.name}</b><p>{item.detail}</p>
      </div>
      {preview&&item.status==="success"&&<Button disabled={busy} onClick={()=>preview(item.id)}>预览结果</Button>}
    </div>)}
  </div>;
}
export function RepairProgressPanel({ progress, cancel }: { progress:RepairProgress; cancel:()=>void }) {
  const p=progress.total>0?Math.min(100,Math.floor(progress.received/progress.total*100)):null;
  return <section className="hint" role="status">
    <strong>{repairProgressLabel(progress)}</strong> <Button onClick={cancel}>取消修复</Button>
    {progress.name&&<p style={{overflowWrap:"anywhere"}}>{progress.name}</p>}
    {p!==null&&<progress max={100} value={p}/>}
    <p>修复阶段无法获得准确百分比，请等待。原文件不会被修改。</p>
    {progress.completed.length>0&&<RepairResults report={{message:"已处理",items:progress.completed}}/>}
  </section>;
}

export function RepairEnginePanel({ desktop, busy, revision, run, configure }: {
  desktop:boolean; busy:boolean; revision:number; run:()=>void; configure:()=>void;
}) {
  const [info,setInfo]=useState<EngineInfo>();
  const [failed,setFailed]=useState(false);
  const [inspection,setInspection]=useState(0);
  useEffect(()=>{
    if(!desktop)return;
    let valid=true;setFailed(false);
    void call<EngineInfo>("repairEngineStatus").then(value=>{if(valid)setInfo(value)}).catch(()=>{if(valid){setInfo(undefined);setFailed(true)}});
    return ()=>{valid=false};
  },[desktop,revision,inspection]);
  return <section aria-label="额外组件">
    <h2>额外组件</h2>
    <p>录像修复需要可选的第三方引擎。首次使用时确认下载并核对 SHA-256；之后可离线使用，不上传录像。</p>
    <div className="settingRow" style={{alignItems:"start"}}>
      <div className="flex-1">
        <strong>untrunc · MP4 索引修复引擎</strong>
        <p>{!desktop?"仅桌面版支持":failed?"引擎状态暂时不可用":!info?"正在检查":info.source==="external"?"已验证已有安装（无需重复下载）":info.source==="cached"?"已安装（已校验缓存）":info.source==="unverified"?"发现已安装位置，但未通过兼容校验":"未安装"} · GPL-2.0</p>
        <p>官方构建：{info?.build??"d286625 / 2026-12-03"}　下载大小：{size(info?.size??13126995)}</p>
        {info&&<p style={{overflowWrap:"anywhere",fontSize:12}}>{info.source==="cached"||info.source==="missing"?"缓存位置":"已发现的位置"}：{info.location}</p>}
        <a href="https://github.com/anthwlock/untrunc" target="_blank" rel="noreferrer">官方项目及源代码</a>
        <p>卸载仅删除已下载的引擎缓存，不会删除原录像或修复后的副本。</p>
      </div>
      {desktop&&<div className="flex flex-col gap-2">
        <Button disabled={busy} onClick={()=>setInspection(v=>v+1)}>检查已有安装</Button>
        <Button disabled={busy} onClick={configure}>指定已安装位置</Button>
        {info?.cacheInstalled&&<Button disabled={busy} onClick={run}>卸载缓存引擎</Button>}
      </div>}
    </div>
  </section>;
}
