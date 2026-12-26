import type { Game } from "./model";
import { bannerDelay, type GameSwitchOptions } from "./game-switch-options";

const slideMs = 400,
  settleMs = 850,
  feather = 13;
const slideEase = "cubic-bezier(.42,0,.25,1)",
  settleEase = "cubic-bezier(.22,.75,.35,1)";
function box(cls: string) {
  const el = document.createElement("span");
  el.className = cls;
  el.setAttribute("aria-hidden", "true");
  return el;
}
// Keep a failed asset from making an unanimated late appearance after its
// transition falls back to the destination theme color. A changed URL (or
// a successful decode on a subsequent switch) clears this local suppression.
const unavailable = new WeakMap<HTMLElement, () => void>();
function suppressFailedPaper(shell: HTMLElement, frame: HTMLElement) {
  const paper = shell.querySelector<HTMLElement>(":scope > .mm-wallpaper");
  const photo = frame.querySelector<HTMLElement>(".mm-motion-photo");
  if (
    !paper ||
    !photo ||
    getComputedStyle(paper).backgroundImage !== photo.style.backgroundImage
  )
    return;
  const node = paper;
  unavailable.get(node)?.();
  const url = node.style.backgroundImage;
  node.dataset.mmMotionUnavailable = "true";
  const observer = new MutationObserver(() => {
    if (!node.isConnected || node.style.backgroundImage !== url) restore();
  });
  function restore() {
    observer.disconnect();
    if (unavailable.get(node) === restore) {
      delete node.dataset.mmMotionUnavailable;
      unavailable.delete(node);
    }
  }
  observer.observe(node, { attributes: true, attributeFilter: ["style"] });
  unavailable.set(node, restore);
}
function surface(shell: HTMLElement, retryUnavailable = false) {
  const frame = box("mm-motion-frame");
  frame.style.backgroundColor = getComputedStyle(shell).backgroundColor;
  const paper = shell.querySelector<HTMLElement>(":scope > .mm-wallpaper");
  if (!paper || (!retryUnavailable && unavailable.has(paper))) return frame;
  const css = getComputedStyle(paper);
  if (css.backgroundImage === "none") return frame;
  const photo = box("mm-motion-photo");
  Object.assign(photo.style, {
    backgroundImage: css.backgroundImage,
    backgroundPosition: css.backgroundPosition,
    backgroundSize: css.backgroundSize,
    backgroundRepeat: css.backgroundRepeat,
    filter: css.filter,
  });
  frame.append(photo);
  return frame;
}
// A fixed leading overlap, not a moving gradient stop: every visible
// leading edge always starts at zero alpha. The extra 13% moves completely
// offscreen, so the viewport becomes opaque without ever hardening the seam.
// Mirror only the narrow leading strip of the same bitmap. Keep the main
// photo at its normal viewport width/crop; one filter/zoom covers both.
function extendReveal(frame: HTMLElement, photo: HTMLElement | null, dir: number) {
  const lead = dir < 0 ? "left" : "right";
  const opposite = lead === "left" ? "right" : "left";
  const fraction = (feather / (100 + feather)) * 100;
  frame.style[lead] = "-" + feather + "%";
  frame.style[opposite] = "0";
  const axis = dir < 0 ? "to right" : "to left";
  frame.style.maskImage = "linear-gradient(" + axis + ",transparent 0%,black " + fraction + "%)";
  if (!photo) return;
  photo.style[lead] = fraction + "%";
  photo.style[opposite] = "0";
  const edge = box("mm-motion-edge");
  Object.assign(edge.style, {
    backgroundImage: photo.style.backgroundImage,
    backgroundPosition: photo.style.backgroundPosition,
    backgroundSize: photo.style.backgroundSize,
    backgroundRepeat: photo.style.backgroundRepeat,
    transform: "scaleX(-1)",
    // Clip the mirrored layer before its transform to avoid painting a full
    // second wallpaper. 30% leaves room for the 24px blur and 12% zoom.
    clipPath: lead === "left" ? "inset(0 70% 0 0)" : "inset(0 0 0 70%)",
  });
  edge.style[lead] = "-100%";
  edge.style[opposite] = "100%";
  photo.append(edge);
}
function resetReveal(frame: HTMLElement, photo: HTMLElement | null) {
  frame.style.left = frame.style.right = "";
  frame.style.maskImage = "";
  if (photo) {
    photo.style.left = photo.style.right = "";
    photo.querySelector(".mm-motion-edge")?.remove();
  }
}

function ready(frame: HTMLElement) {
  const css =
    frame.firstElementChild instanceof HTMLElement
      ? frame.firstElementChild.style.backgroundImage
      : "";
  const url = /^url\("?(.*?)"?\)$/.exec(css)?.[1];
  if (!url) return Promise.resolve(true);
  const image = new Image();
  image.src = url;
  // decode() is the readiness barrier, not a clock. Image dimensions alone
  // after a rejection do not prove that the bitmap is decoded.
  return image.decode().then(
    () => true,
    () => false,
  );
}
type Mode = GameSwitchOptions["paper"];
type Active = {
  finish: () => void;
  freeze: () => HTMLElement;
  depth: number;
  playing: () => boolean;
  queue: (game: Game, mode: Mode, resumeCards?: () => void) => void;
};
const active = new WeakMap<HTMLElement, Active>();
export function stopWallpaper(shell: HTMLElement) {
  active.get(shell)?.finish();
}

/** Capture the old surface before React commits the new theme, not after paint. */
export function prepareWallpaper(
  shell: HTMLElement,
  next: Game,
  mode: Mode,
  resting?: HTMLElement,
): { start: (resumeCards?: () => void) => void; finish: () => void } {
  const older = active.get(shell);
  // Coalesce pathological repeated clicks after two interrupted composites.
  // Keep the exact current picture, settle, then show only the newest request.
  if (older && older.depth >= 3 && older.playing())
    return {
      start: (resumeCards) => older.queue(next, mode, resumeCards),
      finish: older.finish,
    };
  const old = resting ?? (older ? older.freeze() : surface(shell));
  let queued: { game: Game; mode: Mode; resumeCards?: () => void } | undefined;
  let releaseCards: (() => void) | undefined;
  function allowCards() {
    const release = releaseCards;
    releaseCards = undefined;
    release?.();
  }
  const overlay = box("mm-motion-wallpapers");
  const movingOld = box("mm-motion-frame");
  movingOld.append(old);
  overlay.append(movingOld);
  shell.append(overlay);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const animations: Animation[] = [];
  let stopped = false,
    started = false,
    timer = 0;
  const detach = new MutationObserver(() => {
    if (!shell.isConnected) finish();
  });
  if (shell.parentNode) detach.observe(shell.parentNode, { childList: true });
  let incoming: HTMLElement | undefined, departure: Animation | undefined;
  function clean() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    detach.disconnect();
    window.removeEventListener("pagehide", finish);
    reduce.removeEventListener("change", finish);
    document.removeEventListener("visibilitychange", visibility);
    overlay.remove();
    for (const a of animations) a.cancel();
    if (active.get(shell) === state) active.delete(shell);
  }
  function finish() {
    clean();
  }
  function visibility() {
    if (document.hidden) clean();
  }
  function freeze() {
    // A quick second click before decoding has started is exactly the old frame.
    // Once the destination covers the viewport, discard the hidden outgoing tree.
    if (!started) {
      old.remove();
      clean();
      return old;
    }
    if (incoming && departure?.playState === "finished") movingOld.remove();
    for (const a of animations) {
      if ((a.effect as KeyframeEffect | null)?.target?.isConnected) {
        try {
          a.commitStyles();
        } catch {
          /* a detached/cancelled effect has no paint */
        }
      }
    }
    overlay.remove();
    overlay.className = "mm-motion-frame";
    clean();
    return overlay;
  }
  const state: Active = {
    finish,
    freeze,
    depth: older ? older.depth + (older.playing() ? 1 : 0) : 1,
    playing: () => started,
    queue: (game, mode, resumeCards) => {
      if (game === next) {
        queued = undefined;
        if (started) resumeCards?.();
        else releaseCards = resumeCards;
      } else queued = { game, mode, resumeCards };
    },
  };
  active.set(shell, state);
  reduce.addEventListener("change", finish);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", finish);
  const start = (resumeCards?: () => void) => {
    releaseCards = resumeCards;
    if (stopped || !shell.isConnected || shell.dataset.theme !== next) {
      finish();
      resumeCards?.();
      return;
    }
    incoming = surface(shell, true);
    incoming.dataset.mmMotionRole = "incoming";
    overlay.append(incoming);
    incoming.style.opacity = "0";
    const target = incoming;
    const begin = (decoded: boolean) => {
      if (started || stopped) return;
      if (!shell.isConnected) {
        finish();
        return;
      }
      // Only an actual decode success may remove the outgoing wallpaper.
      // If the decoder proves the new image unusable, smooth to its theme
      // base rather than displaying a broken image as an animation layer.
      if (!decoded) {
        suppressFailedPaper(shell, target);
        target.querySelector(".mm-motion-photo")?.remove();
      } else {
        const paper = shell.querySelector<HTMLElement>(
          ":scope > .mm-wallpaper",
        );
        if (paper) unavailable.get(paper)?.();
      }
      started = true;
      clearTimeout(timer);
      const dir = next === "lol" ? -1 : 1;
      function tween(
        el: HTMLElement,
        frames: Keyframe[],
        duration: number,
        easing: string,
        delay = 0,
      ) {
        const anim = el.animate(frames, {
          duration,
          easing,
          delay,
          fill: "both",
        });
        animations.push(anim);
        return anim;
      }
      const exit = old.querySelector<HTMLElement>(":scope > .mm-motion-photo");
      const photo = target.querySelector<HTMLElement>(".mm-motion-photo");
      const base = photo?.style.filter || "none";
      const filtered = (value: string, px: number) =>
        (value && value !== "none" ? value + " " : "") + "blur(" + px + "px)";
      // Prime the incoming bitmap *before* exposing its frame. Relying only
      // on a delayed WAAPI fill can briefly show the underlying sharp image
      // when WebView2 promotes the filter/transform to a compositor layer.
      if (photo) {
        photo.style.transformOrigin = next === "lol" ? "25% 50%" : "75% 50%";
        photo.style.transform = "scale(1.12)";
        photo.style.filter = filtered(base, 24);
      }
      if (exit) {
        const from = exit.style.filter;
        exit.style.filter = filtered(from, 24);
        tween(
          exit,
          [{ filter: from || "none" }, { filter: filtered(from, 24) }],
          155,
          "ease-out",
        );
      } else if (older) {
        const from = old.style.filter || "none";
        old.style.filter = filtered(from, 10);
        tween(
          old,
          [{ filter: from }, { filter: filtered(from, 10) }],
          155,
          "ease-out",
        );
      }
      departure = tween(
        movingOld,
        [
          { transform: "none" },
          { transform: "translateX(" + dir * 7 + "%) scale(1.17)" },
        ],
        slideMs,
        slideEase,
      );
      if (mode === "parallax") {
        target.style.transform = "translateX(" + -dir * 7 + "%) scale(1.17)";
        // Keep opacity at zero until the animation actually starts.
        tween(
          target,
          [
            {
              transform: "translateX(" + -dir * 7 + "%) scale(1.17)",
              opacity: 0,
            },
            { transform: "none", opacity: 1 },
          ],
          slideMs,
          slideEase,
        );
      } else {
        extendReveal(target, photo, dir);
        // 100% is the *extended* frame width. It enters wholly offscreen
        // and leaves the fixed transparent band completely offscreen.
        target.style.transform = "translateX(" + -dir * 100 + "%)";
        target.style.opacity = "1";
        tween(
          target,
          [
            { transform: "translateX(" + -dir * 100 + "%)" },
            { transform: "none" },
          ],
          slideMs,
          slideEase,
        );
      }
      let end = departure;
      if (photo) {
        end = tween(
          photo,
          [
            { transform: "scale(1.12)", filter: filtered(base, 24) },
            { transform: "scale(1)", filter: filtered(base, 0) },
          ],
          settleMs,
          settleEase,
          slideMs,
        );
      }
      // All layers share one document-timeline origin instead of separately
      // resolving pending animation starts across compositor frames.
      const epoch = document.timeline.currentTime;
      if (typeof epoch === "number") {
        for (const a of animations) a.startTime = epoch;
      }
      // Resume the new list against the same clock as the actual wallpaper,
      // including a slow decode or fallback. Do not reveal cards in the gap.
      allowCards();
      // Drop previous frames as soon as they are fully covered, including on reversal.
      void departure.finished.then(
        () => movingOld.remove(),
        () => {},
      );
      void end.finished.then(
        () => {
          if (
            !queued ||
            !shell.isConnected ||
            shell.dataset.theme !== queued.game
          ) {
            finish();
            return;
          }
          const resume = queued;
          target.remove();
          resetReveal(target, photo);
          target.style.opacity = "1";
          target.style.transform = "none";
          if (photo) {
            photo.style.filter = base;
            photo.style.transform = "none";
          }
          finish();
          prepareWallpaper(shell, resume.game, resume.mode, target).start(
            resume.resumeCards,
          );
        },
        () => {},
      );
    };
    // A slow/unavailable image never blocks access to the recordings.
    // Keep the old pixels intact while pending, even beyond this threshold,
    // and let a late success perform the same original biased slide+settle.
    timer = window.setTimeout(allowCards, 3500);
    void ready(target).then(begin, () => begin(false));
  };
  return { start, finish };
}

const rowsActive = new WeakMap<HTMLElement, () => void>();
export function stopCards(shell: HTMLElement) {
  rowsActive.get(shell)?.();
}

export function animateCards(
  shell: HTMLElement,
  game: Game,
  style: GameSwitchOptions["card"],
  defer = false,
): (() => void) | undefined {
  stopCards(shell);
  const view = shell.querySelector<HTMLElement>(".stage > main");
  if (!view) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  if (reduce.matches || document.hidden) return;
  const seen = new WeakSet<HTMLElement>(),
    live = new Set<Animation>();
  let start: number | undefined;
  // Bound late-mount observation, not animation playback. Tall windows may
  // need well over 2200ms for the last visible card to finish.
  const watchForMounts = 2200;
  let observing = true;
  let cancelled = false;
  const isRow = (n: Node) =>
    n instanceof Element &&
    (n.matches(".accountMatch") || !!n.querySelector(".accountMatch"));
  let scanFrame=0;
  const observer = new MutationObserver((changes) => {
    if (!scanFrame && changes.some((change) => Array.from(change.addedNodes).some(isRow)))
      scanFrame=requestAnimationFrame(()=>{scanFrame=0;scan();});
  });
  let timer = 0;
  const detach = new MutationObserver(() => {
    if (!shell.isConnected) cleanup();
  });
  if (shell.parentNode) detach.observe(shell.parentNode, { childList: true });
  window.addEventListener("pagehide", cleanup);
  function cleanup() {
    if (cancelled) return;
    cancelled = true;
    observer.disconnect();
    detach.disconnect();
    clearTimeout(timer);
    cancelAnimationFrame(scanFrame);
    window.removeEventListener("pagehide", cleanup);
    reduce.removeEventListener("change", cleanup);
    document.removeEventListener("visibilitychange", visibility);
    for (const a of live) a.cancel();
    if (rowsActive.get(shell) === cleanup) {
      rowsActive.delete(shell);
    }
  }
  function retire(a: Animation) {
    live.delete(a);
    if (!observing && !live.size) cleanup();
  }
  function visibility() {
    if (document.hidden) cleanup();
  }
  function track(a: Animation) {
    live.add(a);
    if (start === undefined) {
      a.pause();
      a.currentTime = 0;
    }
    void a.finished.then(
      () => {
        a.cancel();
        retire(a);
      },
      () => retire(a),
    );
  }
  const frost = getComputedStyle(shell).getPropertyValue("--mm-panel-frost").trim();
  function scan() {
    if (!view || !shell.isConnected) return;
    const bounds = view.getBoundingClientRect();
    // Groups are ordered vertically. Do not force layout/paint on thousands of
    // content-visibility:auto rows just to find the first visible one.
    const list = view.querySelectorAll<HTMLElement>(
      ".accountMatch[data-game=" + game + "]",
    );
    let lo = 0,
      hi = list.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (list[m].getBoundingClientRect().bottom <= bounds.top) lo = m + 1;
      else hi = m;
    }
    const rows: { row: HTMLElement; gap: number }[] = [];
    for (let i = lo; i < list.length; i++) {
      const r = list[i].getBoundingClientRect();
      if (r.top >= bounds.bottom) break;
      if (r.height > 0) rows.push({row:list[i],gap:Math.max(8,Math.ceil(r.left-bounds.left)+8)});
    }
    // Collect all geometry before creating any animation, avoiding interleaved
    // layout reads and compositor writes.
    // Favor the first screen's real artwork over the overscan rows. The
    // browser decodes asynchronously; the wallpaper clock is never blocked by
    // individual hero assets or new provider requests.
    for (const {row} of rows.slice(0,6)) {
      const poster=row.querySelector<HTMLImageElement>(".matchHeroArt > img");
      if(poster){poster.loading="eager";poster.decoding="async";}
    }
    rows.forEach(({row,gap}, i) => {
      if (seen.has(row)) return;
      seen.add(row);
      const delay = Math.max(
        0,
        slideMs +
          80 +
          bannerDelay(i, rows.length) -
          (start === undefined ? 0 : performance.now() - start),
      );

      const frames =
        style === "blinds"
          ? [
              { transform: "perspective(850px) rotateX(88deg)", opacity: 0 },
              {
                transform: "perspective(850px) rotateX(80deg)",
                opacity: 1,
                offset: 0.09,
              },
              { transform: "perspective(850px) rotateX(0deg)", opacity: 1 },
            ]
          : [
              {
                transform:
                  style === "fly"
                    ? "translateX(calc(-100% - " + gap + "px))"
                    : style === "rise"
                      ? "translateY(18px)"
                      : style === "slide"
                        ? "translateX(" + (game === "lol" ? 30 : -30) + "px)"
                        : "scale(.94)",
                opacity: 0,
              },
              { transform: "none", opacity: 1 },
            ];
      track(
        row.animate(frames, {
          delay,
          duration: 540,
          easing: "cubic-bezier(.24,.67,.33,1)",
          fill: "both",
        }),
      );
      // Animate only the painted row's own blur surface rather than an
      // inherited variable on the entire shell (which invalidates every row).
      if (/^blur\([\d.]+px\)$/.test(frost)) {
        const elapsed=start===undefined?0:performance.now()-start;
        if(elapsed<slideMs+1150){
          const a=row.animate([{backdropFilter:"blur(0px)"},{backdropFilter:frost}],
            {delay:slideMs,duration:1150,easing:"ease-in-out",fill:"both"});
          if(start!==undefined)a.currentTime=elapsed;
          track(a);
        }
      }
    });
  }
  scan();
  observer.observe(view, { subtree: true, childList: true });
  rowsActive.set(shell, cleanup);
  reduce.addEventListener("change", cleanup);
  document.addEventListener("visibilitychange", visibility);
  function resume() {
    if (cancelled || start !== undefined) return;
    start = performance.now();
    for (const a of live) a.play();
    timer = window.setTimeout(() => {
      observer.disconnect();
      observing = false;
      if (!live.size) cleanup();
      // Each registered animation retires after its *actual* finish.
      // Reduced motion, a hidden window, and a new switch still cancel now.
    }, watchForMounts);
  }
  if (!defer) resume();
  return resume;
}
