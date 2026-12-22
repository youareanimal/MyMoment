export type IndexCounts={checked:number;updated:number;unchanged:number;partial:number;rejected:number;unavailable:boolean;reasons:string[]};
export type SyncReport={total:number;reused:number;pending:number;unreadable:number;lol_index?:IndexCounts;val_index?:IndexCounts};
export type SyncAttempt={state:"running"|"success"|"partial"|"failed"|"preview"; at:number; report?:SyncReport; reason?:string};
export const phaseNames=["等待扫描开始","读取无畏契约官方索引","读取英雄联盟官方索引","查找录像目录","扫描与关联录像","汇总本地索引"];
export const syncBadge={running:"同步中",success:"已同步",partial:"部分更新",failed:"同步失败",preview:"只读预览"} as const;
export function finishSync(report:SyncReport,at:number):SyncAttempt {
 const trouble=[report.lol_index,report.val_index].some(c=>c&&(c.rejected>0||c.partial>0||c.unavailable));
 return {state:trouble||report.unreadable>0?"partial":"success",at,report};
}
export function failureLabel(raw:unknown){const msg=String(raw??"");if(/busy|locked|锁定|正被使用/i.test(msg))return "索引数据库正被占用";
 if(/permission|access denied|拒绝访问|权限/i.test(msg))return "没有读取或写入索引的权限";
 if(/disk.*full|空间不足/i.test(msg))return "保存索引的磁盘空间不足";
 if(/not found|不存在|找不到/i.test(msg))return "索引或录像目录不存在";
 return "本次扫描未能完成，未取得完整结果";}
export function filesLine(r:SyncReport){return r.total.toLocaleString()+" 个文件，复用 "+r.reused.toLocaleString()+" 个";}
export function indexLine(name:string,c?:IndexCounts){if(!c)return name+"：未提供来源统计";
 if(c.unavailable)return name+"：索引目录不可用";
 if(!c.checked)return name+"：未发现可导入的索引文件";
 return name+"："+c.checked+" 个来源文件 · 已更新 "+c.updated+" · 未变 "+c.unchanged+" · 部分导入 "+c.partial+" · 失败 "+c.rejected;}
