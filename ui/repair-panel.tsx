import { useEffect, useState } from "react";
import { Button } from "./components";
import { call, size } from "./model";

import { canUseRepairResult, repairResultCounts, type RepairItem, type RepairReport } from "./repair-result-model";
export type { RepairItem, RepairReport } from "./repair-result-model";
export type RepairProgress = {
  stage:string; received:number; total:number; current:number; count:number;
  name:string; completed:RepairItem[];
};
type EngineInfo = { name:string; build:string; installed:boolean; cacheInstalled:boolean; source:"cached"|"external"|"unverified"|"missing"; size:number; location:string };
const stages: Record<string,string> = {
  preflight:"正在核对参考录像及输出位置", engine:"正在检查修复引擎", download:"正在下载 untrunc", "verify-engine":"正在核对引擎 SHA-256",
  "extract-engine":"正在准备修复引擎", copy:"正在建立安全副本", repair:"正在重建 MP4 媒体索引",
  validate:"正在检查媒体结构和多处视频帧", export:"正在另存修复结果",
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
  const labels={success:"已导出",exported:"已导出，未登记",failed:"失败",skipped:"跳过"} as const;
  const counts=repairResultCounts(report.items);
  return <div className="mm-task-body repairResults">
    <dl className="mm-task-summary mm-task-summary--four" aria-label="修复结果摘要">
      <div><dt>成功登记</dt><dd>{counts.success}</dd></div>
      <div><dt>仅导出</dt><dd>{counts.exported}</dd></div>
      <div><dt>失败</dt><dd>{counts.failed}</dd></div>
      <div><dt>跳过</dt><dd>{counts.skipped}</dd></div>
    </dl>
    <p className="mm-task-note">{report.message}</p>
    <div className="mm-task-list" aria-label="修复录像列表">
      {report.items.map(item=><div key={item.id} className="mm-task-repair-row">
        <div className="mm-task-select-slot">
          {toggle&&canUseRepairResult(item)&&<input type="checkbox" aria-label={"选择 "+item.name}
            checked={selected?.has(item.id)??false} disabled={busy} onChange={()=>toggle(item.id)}/>}
        </div>
        <span className="mm-task-repair-status" data-status={item.status}>{item.replaced?"已替换":item.imported?"已收录":labels[item.status]}</span>
        <div className="mm-task-repair-name">
          <b>{item.name}</b>
          {item.outputPath&&<small><span>输出路径：</span>{item.outputPath}</small>}
          <small>{item.detail}</small>
        </div>
        {preview&&canUseRepairResult(item)&&<Button className="mm-task-preview" disabled={busy} onClick={()=>preview(item.id)}>预览</Button>}
      </div>)}
    </div>
  </div>;
}
export function RepairProgressPanel({ progress, cancel }: { progress:RepairProgress; cancel:()=>void }) {
  const p=progress.total>0?Math.min(100,Math.floor(progress.received/progress.total*100)):null;
  return <section className="hint mm-repair-progress" role="status">
    <strong>{repairProgressLabel(progress)}</strong> <Button onClick={cancel}>取消修复</Button>
    {progress.name&&<p style={{overflowWrap:"anywhere"}}>{progress.name}</p>}
    {p!==null&&<progress max={100} value={p}/>}
    <p>{progress.stage==="preflight"?"正在预检；批量中需手选参考或输出目录的录像会跳过，可单条重试。":"修复阶段无法获得准确百分比，请等待。"} 原文件不会被修改。</p>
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
