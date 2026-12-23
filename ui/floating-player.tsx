import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { GripVertical, MoveDiagonal2, X } from "lucide-react";
import { windowSizeAt, savedPlayerSize, savePlayerSize, type Size } from "./player-window-size";
import "./floating-player.css";
import "./player-dossier.css";

type Point = { x: number; y: number };
type PlayerArtwork = { poster?: string; fallback?: string; finalFallback?: string; skin?: string; hero?: string };

// Kept outside .stage: showing a player never participates in the recording list layout.
export function FloatingPlayerWindow({ clip, caption, dossier, artwork, maskStyle, close, blocked, concealed, children }: {
  clip: number; caption: string; dossier: boolean; artwork?: PlayerArtwork; maskStyle: CSSProperties; close: () => void; blocked: boolean; concealed: boolean; children: (poster: ReactNode) => ReactNode;
}) {
  const [failedArt, setFailedArt] = useState<{ clip: number; sources: string[] }>();
  const art = [artwork?.poster, artwork?.fallback, artwork?.finalFallback].find(src =>
    src && !(failedArt?.clip === clip && failedArt.sources.includes(src)));
  const identity = [artwork?.skin || artwork?.hero, caption].filter(Boolean).join(" · ");
  const windowEl = useRef<HTMLElement>(null);
  const scrollEl = useRef<HTMLDivElement>(null);
  const position = useRef<Point | null>(null);
  type Gesture = { id: number; x: number; y: number; rect: DOMRect; handle: HTMLElement; mode: "move" | "resize" };
  const drag = useRef<Gesture | null>(null);
  const size = useRef<Size | null>(null);
  const resize = (request: Size, origin: Point) => {
    const el = windowEl.current;
    if (!el) return;
    const {clientWidth: width, clientHeight: height} = document.documentElement;
    const fitted = windowSizeAt(request, origin, {width, height});
    size.current = fitted;
    el.style.setProperty("--mm-player-width", fitted.width + "px");
    el.style.setProperty("--mm-player-height", fitted.height + "px");
    place(origin);
  };
  const finish = (id?: number) => {
    const d = drag.current;
    if (!d || (id !== undefined && id !== d.id)) return;
    if(d.mode==="resize" && size.current)savePlayerSize(size.current);
    drag.current = null;
    delete d.handle.dataset.dragging;
    if (d.handle.hasPointerCapture(d.id)) d.handle.releasePointerCapture(d.id);
  };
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
    const viewportChanged = () => {
      finish();
      // After the host shrinks, fit within the entire viewport before clamping position.
      if (size.current) {
        const fitted = windowSizeAt(size.current, {x:0,y:0}, {
          width: document.documentElement.clientWidth, height: document.documentElement.clientHeight});
        el.style.setProperty("--mm-player-width", fitted.width + "px");
        el.style.setProperty("--mm-player-height", fitted.height + "px");
      }
      clamp();
    };
    size.current=savedPlayerSize()??null; viewportChanged();
    const observer = new ResizeObserver(clamp);
    observer.observe(el);
    const move = (e: globalThis.PointerEvent) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      if (e.buttons === 0 && e.pointerType === "mouse") { finish(d.id); return; }
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (d.mode === "move") place({x: d.rect.left + dx, y: d.rect.top + dy});
      else resize({width:d.rect.width + dx, height:d.rect.height + dy}, {x:d.rect.left, y:d.rect.top});
    };
    const end = (e: globalThis.PointerEvent) => finish(e.pointerId);
    const blur = () => finish();
    // Capture normally works on the handle. Some embedded WebViews route fast moves to a
    // sibling instead; listening at window level keeps a rapid diagonal drag continuous.
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", viewportChanged);
    return () => {
      finish(); observer.disconnect();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", viewportChanged);
    };
  }, []);
  useLayoutEffect(() => {
    scrollEl.current?.scrollTo(0, 0);
    windowEl.current?.focus({ preventScroll: true });
  }, [clip]);

  useLayoutEffect(() => { if (blocked || concealed) finish(); }, [blocked, concealed]);

  const start = (e: PointerEvent<HTMLElement>, mode: Gesture["mode"]) => {
    if (!e.isPrimary || e.button !== 0 || drag.current || blocked || concealed || !windowEl.current) return;
    e.preventDefault(); // Avoid native drag/select displacing pointer capture when re-grabbing the title.
    e.currentTarget.focus({preventScroll: true});
    const rect = windowEl.current.getBoundingClientRect();
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, rect, mode, handle: e.currentTarget };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.dataset.dragging = "true";
  };
  const nudge = (e: KeyboardEvent<HTMLElement>, mode: Gesture["mode"]) => {
    if (!windowEl.current) return;
    const dir: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const d = dir[e.key];
    if (!d || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const rect = windowEl.current.getBoundingClientRect(), step = e.shiftKey ? 40 : 12;
    if (mode === "move") place({x: rect.left + d[0] * step, y: rect.top + d[1] * step});
    else { resize({width:rect.width + d[0]*step,height:rect.height+d[1]*step},{x:rect.left,y:rect.top}); if(size.current)savePlayerSize(size.current); }
  };

  const poster = art ? (
    <img key={art} src={art} alt="" draggable={false}
      onLoad={dossier ? event => {
        const img = event.currentTarget;
        const aspect = img.naturalWidth / img.naturalHeight;
        img.dataset.format = art === artwork?.finalFallback ? "icon" : aspect < 1.35 ? "pose" : "wide";
      } : undefined}
      onError={() => setFailedArt(prev => ({clip, sources: [...(prev?.clip === clip ? prev.sources : []), art]}))}
    />
  ) : null;
  return (
    <section ref={windowEl} style={maskStyle} className="inspector mm-playerWindow" data-mm-player-window="" data-player-layout={dossier ? "dossier" : "classic"}
      tabIndex={-1} role="dialog" aria-labelledby="mm-player-heading" aria-modal="false"
      inert={blocked} hidden={concealed}>
      <div className="mm-playerBackdrop" aria-hidden="true">
        {!dossier && art && <>
          <img className="pv-ambientImage" src={art} alt="" draggable={false} />
          <img className="pv-focusedImage" src={art} alt="" draggable={false} />
        </>}
      </div>
      <div className="mm-playerTitlebar">
        <div className="mm-playerHandle" tabIndex={0} role="group" aria-label="移动窗口：拖动或使用方向键"
          title="拖动标题栏移动窗口，也可用方向键微调" onKeyDown={e => nudge(e, "move")}
          onDragStart={(e) => e.preventDefault()} onPointerDown={e => start(e, "move")} onLostPointerCapture={e => finish(e.pointerId)}>
          <GripVertical size={17} aria-hidden="true" />
          <div className="mm-playerHeading">
            <h2 id="mm-player-heading">录像预览</h2>
            {dossier && <span className="pv-titleDivider" aria-hidden="true" />}
            {dossier && <span title={identity}>{caption}</span>}
          </div>
        </div>
        <button type="button" className="mm-playerClose" aria-label="关闭录像详情"
          title="关闭（Esc）" onClick={close}><X size={18} aria-hidden="true" /></button>
      </div>
      <div className="mm-playerScroll" ref={scrollEl}>{children(poster)}</div>
      <div className="mm-playerResizeBar">
        <div className="mm-playerResize" role="group" tabIndex={0}
          aria-label="调整预览窗口大小：拖动右下角或使用方向键" title="拖动右下角调整大小，方向键微调"
          onPointerDown={e => start(e, "resize")} onLostPointerCapture={e => finish(e.pointerId)}
          onKeyDown={e => nudge(e, "resize")}>
          <MoveDiagonal2 size={14} aria-hidden="true" />
        </div>
      </div>
    </section>
  );
}
