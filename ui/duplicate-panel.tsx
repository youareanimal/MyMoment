import { size } from "./model";
type Item={id:number;path:string;size:number;reason:string};
export type DuplicatePlan={groups:{digest:string;keep:Item;remove:Item[];extra_keep:Item[]}[];files:number;bytes:number;skipped:number};
export type CleanupResult={path:string;status:"success"|"skipped"|"warning";detail:string;bytes:number};
export function DuplicatePlanView({plan}:{plan:DuplicatePlan}){
  return <div className="mm-task-body">
    <dl className="mm-task-summary mm-task-summary--three" aria-label="清理计划摘要">
      <div><dt>重复录像组</dt><dd>{plan.groups.length}</dd></div>
      <div><dt>拟回收录像</dt><dd>{plan.files}</dd></div>
      <div><dt>拟回收容量</dt><dd>{size(plan.bytes)}</dd></div>
    </dl>
    <p className="mm-task-note">已重新核对整个录像库的完整 SHA-256，不受页面筛选限制。</p>
    {plan.files===0
      ?<p className="mm-task-empty" role="status">未发现可安全清理的重复录像。无需执行清理。</p>
      :<div className="mm-task-list" aria-label="重复录像分组">
        {plan.groups.map((group,i)=><section className="mm-task-group" key={group.digest} aria-label={`重复组 ${i+1}`}>
          <h3>重复组 {i+1} <span>{size(group.keep.size)}</span></h3>
          <div className="mm-task-file"><b className="mm-task-keep">保留</b><span>{group.keep.path}{group.keep.reason&&<small>{group.keep.reason}</small>}</span></div>
          {group.extra_keep.map(v=><div className="mm-task-file" key={v.id}><b className="mm-task-keep">额外保留</b><span>{v.path}<small>{v.reason}</small></span></div>)}
          {group.remove.map(v=><div className="mm-task-file" key={v.id}><b className="mm-task-recycle">移到回收站</b><span>{v.path}</span></div>)}
        </section>)}
      </div>}
    <section className="mm-task-note-section"><strong>保护规则</strong><p>优先保留有关联资料、收藏、标签的录像。归档、迁移、异常或受保护位置不会自动清理。{plan.skipped? `另有 ${plan.skipped} 个候选无法安全确认，已跳过。`:""}</p></section>
    <section className="mm-task-note-section"><strong>回收说明</strong><p>确认后重新核对保留录像和每条副本；文件变化、回收站不可用或发生错误时保留原件。不会永久删除，回收站清空后才可能实际释放磁盘空间。</p></section>
  </div>;
}
export function CleanupResults({items}:{items:CleanupResult[]}){
  const count=items.filter(v=>v.status==="success").length;
  const warning=items.filter(v=>v.status==="warning").length;
  return <div className="mm-task-body">
    <dl className="mm-task-summary mm-task-summary--three">
      <div><dt>已回收</dt><dd>{count}</dd></div>
      <div><dt>需检查</dt><dd>{warning}</dd></div>
      <div><dt>已跳过</dt><dd>{items.length-count-warning}</dd></div>
    </dl>
    <div className="mm-task-list">
      {items.map((v,i)=><div className="mm-task-file" key={i}><b>{v.status==="success"?"已回收":v.status==="warning"?"需检查":"跳过"}</b><span>{v.path}<small>{v.detail}</small></span></div>)}
    </div>
  </div>;
}
