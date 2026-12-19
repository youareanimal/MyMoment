import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { GripVertical, X } from "lucide-react";
import "./floating-player.css";

type Point = { x: number; y: number };
type PlayerArtwork = { poster?: string; fallback?: string; finalFallback?: string; skin?: string; hero?: string };

// Kept outside .stage: showing a player never participates in the recording list layout.
export function FloatingPlayerWindow({ clip, caption, artwork, close, blocked, concealed, children }: {
  clip: number; caption: string; artwork?: PlayerArtwork; close: () => void; blocked: boolean; concealed: boolean; children: ReactNode;
}) {
  const [failedArt, setFailedArt] = useState<{ clip: number; sources: string[] }>();
  const art = [artwork?.poster, artwork?.fallback, artwork?.finalFallback].find(src =>
    src && !(failedArt?.clip === clip && failedArt.sources.includes(src)));
  const identity = [artwork?.skin || artwork?.hero, caption].filter(Boolean).join(" · ");
  const windowEl = useRef<HTMLElement>(null);
  const scrollEl = useRef<HTMLDivElement>(null);
  const position = useRef<Point | null>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; handle: HTMLDivElement } | null>(null);
  const place = (requested: Point | null = position.current) => {
    const el = windowEl.current;
    if (!el || !el.offsetWidth) return;
    const roomX = Math.max(0, document.documentElement.clientWidth - el.offsetWidth);
    const roomY = Math.max(0, document.documentElement.clientHeight - el.offsetHeight);
    const marginX = Math.min(12, roomX / 2), marginY = Math.min(12, roomY / 2);
    const x = Math.round(Math.min(roomX - marginX, Math.max(marginX, requested?.x ?? roomX / 2)));
    const y = Math.round(Math.min(roomY - marginY, Math.max(marginY, requested?.y ?? roomY / 2)));
    el.style.left = x + "px";
    el.style.top = y + "px";
    if (requested) position.current = {x, y};
  };

  useLayoutEffect(() => {
    const el = windowEl.current;
    if (!el) return;
    const clamp = () => place();
    clamp();
    const observer = new ResizeObserver(clamp);
    observer.observe(el);
    const finish = (id?: number) => {
      const d = drag.current;
      if (!d || (id !== undefined && id !== d.id)) return;
      drag.current = null;
      delete d.handle.dataset.dragging;
      if (d.handle.hasPointerCapture(d.id)) d.handle.releasePointerCapture(d.id);
    };
    const move = (e: globalThis.PointerEvent) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      if (e.buttons === 0 && e.pointerType === "mouse") { finish(d.id); return; }
      place({x: e.clientX - d.dx, y: e.clientY - d.dy});
    };
    const end = (e: globalThis.PointerEvent) => finish(e.pointerId);
    const blur = () => finish();
    // Capture normally works on the handle. Some embedded WebViews route fast moves to a
    // sibling instead; listening at window level keeps a rapid diagonal drag continuous.
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", clamp);
    return () => {
      finish(); observer.disconnect();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", clamp);
    };
  }, []);
  useLayoutEffect(() => {
    scrollEl.current?.scrollTo(0, 0);
    windowEl.current?.focus({ preventScroll: true });
  }, [clip]);

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0 || blocked || !windowEl.current) return;
    e.preventDefault(); // Avoid native drag/select displacing pointer capture when re-grabbing the title.
    e.currentTarget.focus({preventScroll: true});
    const rect = windowEl.current.getBoundingClientRect();
    drag.current = { id: e.pointerId, dx: e.clientX - rect.left, dy: e.clientY - rect.top, handle: e.currentTarget };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.dataset.dragging = "true";
  };
  const nudge = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!windowEl.current) return;
    const dir: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const d = dir[e.key];
    if (!d || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const rect = windowEl.current.getBoundingClientRect(), step = e.shiftKey ? 40 : 12;
    place({x: rect.left + d[0] * step, y: rect.top + d[1] * step});
  };

  return (
    <section ref={windowEl} className="inspector mm-playerWindow" data-mm-player-window=""
      tabIndex={-1} role="dialog" aria-labelledby="mm-player-heading" aria-modal="false"
      inert={blocked} hidden={concealed}>
      <div className="mm-playerBackdrop" aria-hidden="true">
        {art && <img key={art} src={art} alt="" draggable={false}
          onError={() => setFailedArt(prev => ({clip, sources: [...(prev?.clip === clip ? prev.sources : []), art]}))} />}
      </div>
      <div className="mm-playerTitlebar">
        <div className="mm-playerHandle" tabIndex={0} role="group" aria-label="移动窗口：拖动或使用方向键"
          title="拖动标题栏移动窗口，也可用方向键微调" onKeyDown={nudge}
          onDragStart={(e) => e.preventDefault()} onPointerDown={start}>
          <GripVertical size={17} aria-hidden="true" />
          <div className="mm-playerHeading">
            <h2 id="mm-player-heading">录像预览</h2>
            <span title={identity}>{identity}</span>
          </div>
        </div>
        <button type="button" className="mm-playerClose" aria-label="关闭录像详情"
          title="关闭（Esc）" onClick={close}><X size={18} aria-hidden="true" /></button>
      </div>
      <div className="mm-playerScroll" ref={scrollEl}>{children}</div>
    </section>
  );
}
