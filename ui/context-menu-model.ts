export type RecordingAction = "play" | "show" | "star" | "unstar" | "organize";

export function canPlayRecording(clip: { online: boolean; hidden: boolean; issue: string }) {
  return clip.online && !clip.hidden && !clip.issue;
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
