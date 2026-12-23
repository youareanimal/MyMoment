export type RepairItem = { id:number; name:string; status:"success"|"failed"|"skipped"|"exported"; resultToken?:string; outputPath?:string; detail:string; replaced?:boolean; imported?:boolean };
export const canUseRepairResult=(item:RepairItem)=>item.status==="success"&&!!item.resultToken&&!item.replaced;
export function repairResultSelection(items:readonly RepairItem[],ids:ReadonlySet<number>) {
  return items.filter(item=>ids.has(item.id)&&canUseRepairResult(item))
    .map(item=>({id:item.id,token:item.resultToken!}));
}
export type RepairReport = { message:string; items:RepairItem[] };

export function repairResultCounts(items:readonly RepairItem[]) {
  const counts={success:0,exported:0,failed:0,skipped:0};
  items.forEach(item=>counts[item.status]++);
  return counts;
}
