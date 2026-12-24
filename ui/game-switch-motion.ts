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
function surface(shell: HTMLElement) {
  const frame = box("mm-motion-frame");
  frame.style.backgroundColor = getComputedStyle(shell).backgroundColor;
  const paper = shell.querySelector<HTMLElement>(":scope > .mm-wallpaper");
  if (!paper) return frame;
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
function ready(frame: HTMLElement) {
  const css =
    frame.firstElementChild instanceof HTMLElement
      ? frame.firstElementChild.style.backgroundImage
      : "";
  const url = /^url\("?(.*?)"?\)$/.exec(css)?.[1];
  if (!url) return Promise.resolve();
  const image = new Image();
  image.src = url;
  return image.decode().catch(() => {});
}
type Mode = GameSwitchOptions["paper"];
type Active = {
  finish: () => void;
  freeze: () => HTMLElement;
  depth: number;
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
  if (older && older.depth >= 3)
    return {
      start: (resumeCards) => older.queue(next, mode, resumeCards),
      finish: older.finish,
    };
  const old = resting ?? (older ? older.freeze() : surface(shell));
  let queued: { game: Game; mode: Mode; resumeCards?: () => void } | undefined;
  let releaseCards: (() => void) | undefined;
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
  let incoming: HTMLElement | undefined, departure: Animation | undefined;
  function clean() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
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
    depth: older ? older.depth + 1 : 1,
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
  const start = (resumeCards?: () => void) => {
    releaseCards = resumeCards;
    if (stopped || !shell.isConnected || shell.dataset.theme !== next) {
      finish();
      resumeCards?.();
      return;
    }
    incoming = surface(shell);
    incoming.dataset.mmMotionRole = "incoming";
    overlay.append(incoming);
    incoming.style.opacity = "0";
    const target = incoming;
    const begin = () => {
      if (started || stopped) return;
      started = true;
      clearTimeout(timer);
      target.style.opacity = "1";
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
      const filtered = (value: string, px: number) =>
        (value && value !== "none" ? value + " " : "") + "blur(" + px + "px)";
      if (exit) {
        const from = exit.style.filter;
        tween(
          exit,
          [{ filter: from || "none" }, { filter: filtered(from, 24) }],
          155,
          "ease-out",
        );
      } else if (older) {
        tween(
          old,
          [{ filter: "blur(0px)" }, { filter: "blur(10px)" }],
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
        const axis = dir < 0 ? "to right" : "to left";
        target.style.maskImage =
          "linear-gradient(" +
          axis +
          ",transparent var(--mm-feather-edge),black calc(var(--mm-feather-edge) + " +
          feather +
          "%))";
        tween(
          target,
          [
            { transform: "translateX(" + -dir * 100 + "%)" },
            { transform: "none" },
          ],
          slideMs,
          slideEase,
        );
        tween(
          target,
          [
            { "--mm-feather-edge": "0%" },
            { "--mm-feather-edge": "0%", offset: 0.6 },
            { "--mm-feather-edge": "-" + feather + "%" },
          ],
          slideMs,
          slideEase,
        );
      }
      const photo = target.querySelector<HTMLElement>(".mm-motion-photo");
      let end = departure;
      if (photo) {
        const base = photo.style.filter;
        photo.style.transformOrigin = next === "lol" ? "25% 50%" : "75% 50%";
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
      // Resume the new list against the same clock as the actual wallpaper,
      // including a slow decode or fallback. Do not reveal cards in the gap.
      releaseCards?.();
      releaseCards = undefined;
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
          target.style.maskImage = "";
          finish();
          prepareWallpaper(shell, resume.game, resume.mode, target).start(
            resume.resumeCards,
          );
        },
        () => {},
      );
    };
    timer = window.setTimeout(begin, 3500);
    void ready(target).then(begin, begin);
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
  const stopAfter = 2200;
  let cancelled = false;
  const isRow = (n: Node) =>
    n instanceof Element &&
    (n.matches(".accountMatch") || !!n.querySelector(".accountMatch"));
  const observer = new MutationObserver((changes) => {
    if (changes.some((change) => Array.from(change.addedNodes).some(isRow)))
      scan();
  });
  let timer = 0;
  function cleanup() {
    cancelled = true;
    observer.disconnect();
    clearTimeout(timer);
    reduce.removeEventListener("change", cleanup);
    document.removeEventListener("visibilitychange", visibility);
    for (const a of live) a.cancel();
    delete shell.dataset.mmCardFrost;
    rowsActive.delete(shell);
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
        live.delete(a);
      },
      () => live.delete(a),
    );
  }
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
    const rows: HTMLElement[] = [];
    for (let i = lo; i < list.length; i++) {
      const r = list[i].getBoundingClientRect();
      if (r.top >= bounds.bottom) break;
      if (r.height > 0) rows.push(list[i]);
    }
    rows.forEach((row, i) => {
      if (seen.has(row)) return;
      seen.add(row);
      const delay = Math.max(
        0,
        slideMs +
          80 +
          bannerDelay(i, rows.length) -
          (start === undefined ? 0 : performance.now() - start),
      );
      const gap = Math.max(
        8,
        Math.ceil(row.getBoundingClientRect().left - bounds.left) + 8,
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
    });
  }
  const frost = getComputedStyle(shell)
    .getPropertyValue("--mm-panel-frost")
    .trim();
  if (/^blur\([\d.]+px\)$/.test(frost)) {
    shell.dataset.mmCardFrost = "on";
    const a = shell.animate(
      [{ "--mm-card-frost": "0px" }, { "--mm-card-frost": frost.slice(5, -1) }],
      { delay: slideMs, duration: 1150, easing: "ease-in-out", fill: "both" },
    );
    void a.finished.then(
      () => {
        if (rowsActive.get(shell) === cleanup) delete shell.dataset.mmCardFrost;
      },
      () => {},
    );
    track(a);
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
    timer = window.setTimeout(cleanup, stopAfter);
  }
  if (!defer) resume();
  return resume;
}
