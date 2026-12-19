import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Settings, X } from "lucide-react";
import { Button } from "./components";
import "./top-game-glow-editor.css";

type Point = { left: number; top: number; maxHeight: number };

export function TopGameGlowEditor({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState<Point>();
  const gear = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const id = useId();
  const close = () => { setOpen(false); gear.current?.focus(); };

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = gear.current;
    const box = panel.current;
    if (!anchor || !box) return;
    const place = () => {
      const viewport = window.visualViewport;
      const startX = viewport?.offsetLeft ?? 0;
      const startY = viewport?.offsetTop ?? 0;
      const viewWidth = viewport?.width ?? innerWidth;
      const viewHeight = viewport?.height ?? innerHeight;
      const a = anchor.getBoundingClientRect();
      if (a.bottom <= startY || a.top >= startY + viewHeight) {
        setOpen(false);
        return;
      }
      const width = Math.min(box.offsetWidth, viewWidth - 16);
      const left = Math.max(startX + 8, Math.min(a.right - width, startX + viewWidth - width - 8));
      const below = startY + viewHeight - a.bottom - 16;
      const above = a.top - startY - 16;
      const contentNeeded = box.scrollHeight + 2;
      const openAbove = below < contentNeeded && above > below;
      const maxHeight = Math.max(0, openAbove ? above : below);
      const top = openAbove ? Math.max(startY + 8, a.top - 8 - Math.min(contentNeeded, maxHeight)) : a.bottom + 8;
      setPoint(old => old?.left === left && old.top === top && old.maxHeight === maxHeight
        ? old : { left, top, maxHeight });
    };
    const outside = (event: PointerEvent | FocusEvent) => {
      const target = event.target;
      if (target instanceof Node && !anchor.contains(target) && !box.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      anchor.focus();
    };
    place();
    const focus = requestAnimationFrame(() => box.querySelector("input")?.focus({ preventScroll: true }));
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      cancelAnimationFrame(focus);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open]);

  return <>
    <Button ref={gear} className="mm-tab-glow-settings-button" type="button" aria-haspopup="dialog"
      aria-controls={open ? id : undefined} aria-expanded={open}
      aria-label="快速编辑底部高光" title="快速编辑底部高光"
      onClick={() => { if (!open) setPoint(undefined); setOpen(value => !value); }}>
      <Settings size={15} aria-hidden="true" />
      浮窗调整
    </Button>
    {open && createPortal(
      <section ref={panel} id={id} role="dialog" aria-labelledby={id + "-title"}
        className="mm-tab-glow-popover" style={point ?? { visibility: "hidden" }}>
        <div className="mm-tab-glow-popover-head">
          <h2 id={id + "-title"}>选中按钮底部高光</h2>
          <button type="button" aria-label="关闭底部高光编辑" onClick={close}><X size={15} aria-hidden="true" /></button>
        </div>
        <p>两款主题共用，颜色各用当前游戏的强调色。</p>
        {children}
      </section>, document.body
    )}
  </>;
}
