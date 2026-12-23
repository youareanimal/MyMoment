import { size } from "./model";
type Item={id:number;path:string;size:number;reason:string};
export type DuplicatePlan={groups:{digest:string;keep:Item;remove:Item[];extra_keep:Item[]}[];files:number;bytes:number;skipped:number};
export type CleanupResult={path:string;status:"success"|"skipped"|"warning";detail:string;bytes:number};
export function DuplicatePlanView({plan}:{plan:DuplicatePlan}){
  return <div>
    <p>已重新核对整个录像库的完整 SHA-256，不受页面筛选限制。{plan.groups.length} 组 · 拟清理 {plan.files} 条 · {size(plan.bytes)}（回收站清空后才可能实际释放磁盘空间）。</p>
    <p>优先保留有关联资料、收藏、标签的录像。归档、迁移、异常或受保护位置不会自动清理。{plan.skipped? `另有 ${plan.skipped} 个候选无法安全确认，已跳过。`:""}</p>
    <div style={{maxHeight:"45vh",overflowY:"auto",overflowWrap:"anywhere"}}>
      {plan.groups.map((group,i)=><section key={group.digest} aria-label={`重复组 ${i+1}`}>
        <h3>重复组 {i+1} · {size(group.keep.size)}</h3>
        <p><strong>保留：</strong>{group.keep.path} {group.keep.reason&&`（${group.keep.reason}）`}</p>
        {group.extra_keep.map(v=><p key={v.id}><strong>额外保留：</strong>{v.path}（{v.reason}）</p>)}
        {group.remove.map(v=><p key={v.id}><strong>移到回收站：</strong>{v.path}</p>)}
      </section>)}
    </div>
    <p>确认后将重新核对保留录像和每条副本。文件变化、回收站不可用或其它错误时保留原件；不会永久删除。</p>
  </div>;
}
export function CleanupResults({items}:{items:CleanupResult[]}){
  const count=items.filter(v=>v.status==="success").length;
  return <div><p>成功回收 {count} / {items.length} 条；其余已跳过或需要检查。</p>
    <div style={{maxHeight:"50vh",overflowY:"auto",overflowWrap:"anywhere"}}>
      {items.map((v,i)=><p key={i}><b>{v.status==="success"?"已回收":v.status==="warning"?"需检查":"跳过"}</b> · {v.path}<br/>{v.detail}</p>)}
    </div></div>;
}
