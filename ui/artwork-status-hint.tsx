import { invoke } from "@tauri-apps/api/core";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { artworkHint, artworkPresentation, artworkRequest, artworkRequestId, parseArtworkStatus,
  type ArtworkCandidate, type ArtworkRequest, type ArtworkStatus } from "./artwork-status";
import "./artwork-status-hint.css";

export type ArtworkHintControl = {
  pointer(row: HTMLElement, x: number, y: number, type: string): void;
  leave(): void;
  focus(row?: HTMLElement): void;
  dismiss(): void;
};

function readSlot(row: HTMLElement) {
  const art = row.querySelector<HTMLElement>(".matchHeroBackdrop");
  if (!art || getComputedStyle(art).visibility === "hidden" || art.getBoundingClientRect().width < 1) return;
  const avatarSlot = art.querySelector<HTMLElement>(".matchHeroAvatar");
  const posterSlot = art.querySelector<HTMLElement>(".matchHeroArt");
  const avatarVisible = !!avatarSlot && getComputedStyle(avatarSlot).display !== "none";
  const avatarOnly = avatarVisible && art.dataset.noPoster !== "true";
  const slot = (avatarVisible ? avatarSlot : posterSlot) ?? art;
  const rect = slot.getBoundingClientRect();
  const bounds = row.getBoundingClientRect();
  return {
    slot, avatarOnly, avatarVisible,
    left: Math.max(bounds.left, rect.left), right: Math.min(bounds.right, rect.right),
    top: Math.max(bounds.top, rect.top), bottom: Math.min(bounds.bottom, rect.bottom),
  };
}

export function ArtworkStatusHint({control, id, candidates, active, portrait}: {
  control: Ref<ArtworkHintControl>; id: string; candidates: readonly ArtworkCandidate[];
  active?: string; portrait?: string;
}) {
  const pointing = useRef(false), focused = useRef<HTMLElement | null>(null);
  const pointerRow = useRef<HTMLElement | null>(null);
  const pointerPosition = useRef<{x: number; y: number; row: HTMLElement}>(undefined);
  const pointerFrame = useRef(0);
  const dismissed = useRef(false);
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [states, setStates] = useState<ReadonlyMap<string, ArtworkStatus>>(() => new Map());
  const [, refreshImage] = useState(0);
  const syncAnchor = () => setAnchor(dismissed.current ? undefined : focused.current ?? pointerRow.current ?? undefined);
  const updatePointer = () => {
    const position = pointerPosition.current;
    const slot = position && readSlot(position.row);
    const inside = !!position && !!slot && position.x >= slot.left && position.x <= slot.right
      && position.y >= slot.top && position.y <= slot.bottom;
    if (inside === pointing.current) return;
    pointing.current = inside;
    pointerRow.current = inside ? position.row : null;
    dismissed.current = false;
    syncAnchor();
  };
  useImperativeHandle(control, () => ({
    pointer(row, x, y, type) {
      if (type === "touch") return;
      pointerPosition.current = {row, x, y};
      if (!pointerFrame.current) pointerFrame.current = requestAnimationFrame(() => {
        pointerFrame.current = 0; updatePointer();
      });
    },
    leave() {
      cancelAnimationFrame(pointerFrame.current); pointerFrame.current = 0;
      pointerPosition.current = undefined; pointing.current = false; pointerRow.current = null;
      dismissed.current = false; syncAnchor();
    },
    focus(row) { focused.current = row ?? null; dismissed.current = false; syncAnchor(); },
    dismiss() { dismissed.current = true; syncAnchor(); },
  }), []);
  useEffect(() => () => cancelAnimationFrame(pointerFrame.current), []);

  const slot = anchor && readSlot(anchor);
  const {chain, currentSrc} = artworkPresentation(candidates, active, portrait, !!slot?.avatarVisible, !!slot?.avatarOnly);
  const face = slot?.avatarVisible ? slot.slot.querySelector<HTMLElement>(".face") : undefined;
  const image = slot?.avatarVisible ? face?.querySelector<HTMLImageElement>("img.art") : slot?.slot.querySelector<HTMLImageElement>("img");
  const layer = face?.dataset.artworkState === "failed" ? "failed"
    : image?.getAttribute("src") === currentSrc && image?.complete && image.naturalWidth > 0 ? "ready" : "pending";
  const normallyLoaded = layer === "ready" && currentSrc === chain[0]?.src;
  const requestSources = anchor && slot && !normallyLoaded ? chain.map(({src}) => src).join("\n") : "";
  const stillLoading = layer === "pending" && !!currentSrc;
  // Pull only for the currently inspected banner. Each poll reads bounded
  // snapshots; it never starts an image request or fans out to other rows.
  useEffect(() => {
    if (!anchor || !requestSources || !("__TAURI_INTERNALS__" in window)) return;
    const requests = requestSources.split("\n").map(artworkRequest).filter((r): r is ArtworkRequest => !!r);
    if (!requests.length) return;
    const keys = new Set(requests.map(artworkRequestId));
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const snapshot = await invoke<unknown>("artwork_status", {requests});
        if (stopped || !Array.isArray(snapshot)) return;
        setStates(previous => {
          let next: Map<string, ArtworkStatus> | undefined;
          for (const value of snapshot) {
            const status = parseArtworkStatus(value);
            if (!status) continue;
            const id = artworkRequestId(status);
            if (!keys.has(id) || ((next ?? previous).get(id)?.revision ?? -1) >= status.revision) continue;
            next ??= new Map(previous);
            next.set(id, status);
            if (next.size > 16) next.delete(next.keys().next().value!);
          }
          return next ?? previous;
        });
        if (stillLoading) timer = setTimeout(poll, 280);
      } catch { /* Image events retain a truthful generic fallback. */ }
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [anchor, requestSources, stillLoading]);

  useLayoutEffect(() => {
    if (!anchor) return;
    let frame = 0;
    const update = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; updatePointer(); refreshImage(n => n + 1); });
    };
    const imageEvent = (event: Event) => {
      if (event.target instanceof HTMLImageElement && event.target.matches(".matchHeroArt > img, .matchHeroAvatar .face > img.art")) update();
    };
    anchor.addEventListener("load", imageEvent, true);
    anchor.addEventListener("error", imageEvent, true);
    // Scrolling and resizing can move the art onto a narrow-window portrait.
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { dismissed.current = true; syncAnchor(); }
    };
    window.addEventListener("keydown", escape);
    return () => {
      cancelAnimationFrame(frame);
      anchor.removeEventListener("load", imageEvent, true);
      anchor.removeEventListener("error", imageEvent, true);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      window.removeEventListener("keydown", escape);
    };
  }, [anchor]);

  if (!slot || slot.bottom <= 0 || slot.top >= window.innerHeight) return null;
  const hint = artworkHint({chain, active: currentSrc, layer, status: src => {
    const request = artworkRequest(src);
    return request ? states.get(artworkRequestId(request)) : undefined;
  }});
  if (!hint) return null;
  const roomBelow = window.innerHeight - slot.bottom;
  const above = roomBelow < 150 && slot.top > roomBelow;
  return createPortal(<div id={id} className="artworkStatusHint" role="tooltip" aria-live="polite"
    data-pending={hint.pending || undefined}
    style={{left: Math.min(Math.max(slot.left + 8, 8), Math.max(8, window.innerWidth - 300)),
      ...(above ? {bottom: Math.max(8, window.innerHeight - slot.top + 4)} : {top: Math.max(8, slot.bottom + 4)})}}>
    <strong>{hint.title}</strong>
    {hint.details.map((line, i) => <span key={i}>{line}</span>)}
  </div>, document.body);
}
