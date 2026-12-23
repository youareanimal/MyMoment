export type RepairItem = { id:number; name:string; status:"success"|"failed"|"skipped"|"exported"; resultToken?:string; detail:string; replaced?:boolean; imported?:boolean };
export const canUseRepairResult=(item:RepairItem)=>item.status==="success"&&!!item.resultToken&&!item.replaced;
export function repairResultSelection(items:readonly RepairItem[],ids:ReadonlySet<number>) {
  return items.filter(item=>ids.has(item.id)&&canUseRepairResult(item))
    .map(item=>({id:item.id,token:item.resultToken!}));
}
export type RepairReport = { message:string; items:RepairItem[] };
