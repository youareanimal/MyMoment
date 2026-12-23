export type RecordingAction = "play" | "repair" | "show" | "star" | "unstar" | "organize";

export function canPlayRecording(clip: { online: boolean; hidden: boolean; issue: string }) {
  return clip.online && !clip.hidden && !clip.issue;
}

export function canRepairRecording(clip: { online:boolean; hidden:boolean; issue:string }) {
  return clip.online && !clip.hidden && clip.issue === "缺少 moov";
}
export function repairableRecordingIds(clips: readonly {id:number; online:boolean; hidden:boolean; issue:string}[]): number[] {
  return Array.from(new Set(clips.filter(canRepairRecording).map(clip=>clip.id)));
}
export function recordingActions(
  clip: { online: boolean; hidden: boolean; issue: string; star: boolean },
  desktop: boolean,
  batch: boolean,
): RecordingAction[] {
  if (clip.hidden) return [];
  const actions: RecordingAction[] = [];
  if (!batch && canPlayRecording(clip)) actions.push("play");
  if (desktop) {
    if (!batch && canRepairRecording(clip)) actions.push("repair");
    if (clip.online) actions.push("show");
    actions.push(clip.star ? "unstar" : "star", "organize");
  }
  return actions;
}

export type Box = { left: number; top: number; right: number; bottom: number };
export function menuPosition(x: number, y: number, width: number, height: number, bounds: Box) {
  const gap = 8;
  const fit = (at: number, length: number, start: number, end: number) => {
    const flipped = at + length + gap > end ? at - length : at;
    return Math.max(start + gap, Math.min(flipped, end - length - gap));
  };
  return { left: fit(x, width, bounds.left, bounds.right), top: fit(y, height, bounds.top, bounds.bottom) };
}

export function menuFocusIndex(key: string, current: number, count: number) {
  if (!count) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return (current + 1) % count;
  if (key === "ArrowUp") return current < 1 ? count - 1 : current - 1;
  return undefined;
}

export function childMenuPosition(owner: Box, menuWidth: number, menuHeight:number, bounds:Box) {
  const gap=8, overlap=3;
  const rightSpace=bounds.right-gap-owner.right, leftSpace=owner.left-bounds.left-gap;
  const side=rightSpace>=menuWidth-overlap || rightSpace>=leftSpace ? "right" : "left";
  const x=side==="right"?owner.right-overlap:owner.left-menuWidth+overlap;
  const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(v,hi));
  return {side, left:clamp(x,bounds.left+gap,bounds.right-gap-menuWidth),
    top:clamp(owner.top-4,bounds.top+gap,bounds.bottom-gap-menuHeight)} as const;
}
type XY={x:number;y:number};
/** True when movement is proceeding through the triangle from the open row to the child panel edge. */
export function aimsAtSubmenu(origin:XY|undefined, now:XY, child:Box, side:"left"|"right") {
  if(!origin)return false;
  const edge=side==="right"?child.left:child.right;
  const dx=edge-origin.x, traveled=now.x-origin.x;
  if(Math.abs(dx)<1 || Math.abs(traveled)<1 || dx*traveled<=0)return false;
  const t=traveled/dx;
  if(t<0 || t>1.12)return false;
  const low=origin.y+(child.top-12-origin.y)*t, high=origin.y+(child.bottom+12-origin.y)*t;
  return now.y>=low-5 && now.y<=high+5;
}
