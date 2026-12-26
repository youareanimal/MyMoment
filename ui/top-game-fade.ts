import { flushSync } from "react-dom";
import type { Game } from "./model";
import {prepareWallpaper, stopWallpaper, animateCards, stopCards} from "./game-switch-motion";
import {readOptions, type GameSwitchOptions} from "./game-switch-options";
import "./top-game-fade.css";

const themeFadeMs = 400;
type ThemeFade = { from?: string; to: Game; backdrop: HTMLElement; finish: () => void };
const fades = new WeakMap<HTMLElement, ThemeFade>();

function layer(parent: HTMLElement, name: string) {
  const node = document.createElement("span");
  node.className = name;
  node.setAttribute("aria-hidden", "true");
  parent.append(node);
  return node;
}

// Navigation commits now. Only the wall and chrome colors are animated;
// the scrollport, glass panels, and new recordings never receive opacity.
function crossFade(trigger: HTMLElement, next: Game | undefined, change: () => void) {
  const root = document.documentElement;
  const shell = trigger.closest<HTMLElement>(".shell");
  if (!shell || root.dataset.motionComparison === "true") { change(); return; }
  // An unbound recording-tab click neither starts nor cancels a theme fade.
  if (!next || shell.dataset.theme === next) { flushSync(change); return; }

  const previous = fades.get(shell);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  if (reduce.matches || document.hidden || typeof shell.animate !== "function") {
    previous?.finish();
    flushSync(change);
    return;
  }
  const from = shell.dataset.theme;
  const initialAlpha = previous && previous.to === from && previous.from === next
    ? Math.max(0, Math.min(1, 1 - Number(getComputedStyle(previous.backdrop).opacity)))
    : 1;
  const paper = shell.querySelector<HTMLElement>(":scope > .mm-wallpaper");
  const paint = paper && getComputedStyle(paper);
  const backgroundColor = getComputedStyle(shell).backgroundColor;
  const photo = paint && paint.backgroundImage !== "none" ? {
    backgroundImage: paint.backgroundImage,
    backgroundPosition: paint.backgroundPosition,
    backgroundSize: paint.backgroundSize,
    backgroundRepeat: paint.backgroundRepeat,
    filter: paint.filter,
  } : undefined;
  const chrome = [...shell.querySelectorAll<HTMLElement>(
    ":scope > aside, :scope > .workspace > header, :scope > .workspace > .stage")
  ].map(el => [el, getComputedStyle(el).backgroundColor] as const);

  previous?.finish();
  const backdrop = layer(shell, "mm-live-fade-backdrop");
  backdrop.style.backgroundColor = backgroundColor;
  if (photo) Object.assign(layer(backdrop, "mm-live-fade-photo").style, photo);
  const animations: Animation[] = [];
  const state: ThemeFade = { from, to: next, backdrop, finish };
  function finish() {
    reduce.removeEventListener("change", reduced);
    for (const a of animations.splice(0)) a.cancel();
    backdrop.remove();
    if (fades.get(shell!) === state) {
      fades.delete(shell!);
      delete root.dataset.mmGameCrossfade;
    }
  }
  function reduced(e: MediaQueryListEvent) { if (e.matches) finish(); }
  const motion = { duration: themeFadeMs, easing: "ease-in-out", fill: "both" } as const;
  fades.set(shell, state);
  root.dataset.mmGameCrossfade = "on";
  reduce.addEventListener("change", reduced);

  try { flushSync(change); } catch (error) { finish(); throw error; }
  if (!shell.isConnected || shell.dataset.theme !== next || reduce.matches) { finish(); return; }

  const paperFade = backdrop.animate([{ opacity: initialAlpha }, { opacity: 0 }], motion);
  animations.push(paperFade);
  for (const [el, backgroundColor] of chrome) {
    const end = getComputedStyle(el).backgroundColor;
    if (el.isConnected && backgroundColor !== end)
      animations.push(el.animate([{ backgroundColor }, { backgroundColor: end }], motion));
  }
  void paperFade.finished.then(finish, finish);
}

/** Only a real game change animates the library; a pinned theme must not move its wallpaper. */
export function beginTopGameFade(trigger:HTMLElement,next:Game|undefined,change:()=>void,options:GameSwitchOptions=readOptions()) {
  const shell=trigger.closest<HTMLElement>(".shell");
  if(!shell || document.documentElement.dataset.motionComparison==="true"){change();return}
  const destination=trigger.dataset.gameTab as Game|undefined;
  const switchingCards=!!destination && trigger.getAttribute("aria-pressed")!=="true";
  const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden || !shell.animate;
  if(!options.enabled || reduced) {
    stopCards(shell);stopWallpaper(shell);
    crossFade(trigger,next,change);
    return;
  }
  if(!next || shell.dataset.theme===next) {
    flushSync(change);
    if(switchingCards)animateCards(shell,destination!,options.card,false,options.timing);
    return;
  }
  fades.get(shell)?.finish();
  const wall=prepareWallpaper(shell,next,options.paper);
  try {flushSync(change)} catch(error) {wall.finish();throw error}
  const resumeCards=switchingCards?animateCards(shell,destination!,options.card,true,options.timing):undefined;
  wall.start(resumeCards);
}

const endSpotlightExit = new WeakMap<HTMLButtonElement, () => void>();
export function aimTopGameSpotlight(button: HTMLButtonElement, x: number, y: number, pointerType: string) {
  if (pointerType === "touch" || document.documentElement.dataset.motionComparison === "true") return;
  const rect = button.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const percent = (distance: number, total: number) => Math.min(100, Math.max(0, distance / total * 100)) + "%";
  endSpotlightExit.get(button)?.();
  delete button.dataset.tabLightExiting;
  button.dataset.tabLightPointer = "true";
  button.style.setProperty("--mm-game-tab-light-x", percent(x - rect.left, rect.width));
  button.style.setProperty("--mm-game-tab-light-y", percent(y - rect.top, rect.height));
}

export function releaseTopGameSpotlight(button: HTMLButtonElement) {
  if (!button.hasAttribute("data-tab-light-pointer")) return;
  delete button.dataset.tabLightPointer;
  button.dataset.tabLightExiting = "true";
  endSpotlightExit.get(button)?.();
  const spot = button.querySelector<HTMLElement>(".mm-top-game-spotlight");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let timer = 0;
  function cancel() {
    window.clearTimeout(timer);
    spot?.removeEventListener("transitionend", settleOnExit);
    reduced.removeEventListener("change", settleOnReducedMotion);
    endSpotlightExit.delete(button);
  }
  function finish() {
    cancel();
    // Reset coordinates only after the pointer light is fully transparent.
    button.style.removeProperty("--mm-game-tab-light-x");
    button.style.removeProperty("--mm-game-tab-light-y");
    delete button.dataset.tabLightExiting;
  }
  function settleOnExit(event: TransitionEvent) {
    if (spot && event.propertyName === "opacity" && Number(getComputedStyle(spot).opacity) < .001) finish();
  }
  function settleOnReducedMotion(event: MediaQueryListEvent) { if (event.matches) finish(); }
  if (reduced.matches) { finish(); return; }
  endSpotlightExit.set(button, cancel);
  spot?.addEventListener("transitionend", settleOnExit);
  reduced.addEventListener("change", settleOnReducedMotion);
  // Handles an already invisible light (for example when its slider is zero).
  timer = window.setTimeout(finish, 420);
}


// Give an already painted hover spot a short, smoothly reversible boost.
// The exact same gradient and position are used before, during, and after.
let finishTabPressCircle: (() => void) | undefined;
export function showTopGamePressCircle(button: HTMLButtonElement, pointer: PointerEvent) {
  if (!pointer.isPrimary || pointer.button !== 0 ||
      (pointer.pointerType !== "mouse" && pointer.pointerType !== "pen") ||
      document.documentElement.hasAttribute("data-motion-comparison") ||
      matchMedia("(forced-colors: active)").matches) return;
  finishTabPressCircle?.();
  aimTopGameSpotlight(button, pointer.clientX, pointer.clientY, pointer.pointerType);
  const style = getComputedStyle(button);
  function read(name: string, fallback: number) {
    const value = Number.parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  }
  const enabled = read("--mm-game-tab-glow-width",184) > 0 && read("--mm-game-tab-glow-alpha",.35) > 0 &&
    (read("--mm-tab-press-width-multiplier",1.2) > 1 || read("--mm-tab-press-opacity-multiplier",1.2) > 1);
  button.dataset.tabPressCircle = enabled ? "on" : "off";
  const pointerId = pointer.pointerId;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const began = performance.now();
  const listener = new AbortController();
  const { signal } = listener;
  let returning = false;
  let wait = 0;
  let clean = 0;
  function end() {
    listener.abort();
    window.clearTimeout(wait);
    window.clearTimeout(clean);
    delete button.dataset.tabPressCircle;
    if (finishTabPressCircle === end) finishTabPressCircle = undefined;
  }
  finishTabPressCircle = end;
  function returnToHover() {
    if (returning) return;
    returning = true;
    if (!enabled || reduced.matches) { end(); return; }
    // Brief real taps should still show a visible boost, without delaying the click.
    wait = window.setTimeout(() => {
      button.dataset.tabPressCircle = "returning";
      clean = window.setTimeout(end, 230);
    }, Math.max(0, 74 - (performance.now() - began)));
  }
  function onUp(event: PointerEvent) { if (event.pointerId === pointerId) returnToHover(); }
  function onCancel(event: PointerEvent) { if (event.pointerId === pointerId) end(); }
  function checkUp(event: PointerEvent) {
    if (event.pointerId === pointerId && !(event.buttons & 1)) returnToHover();
  }
  function checkVisible() { if (document.hidden) end(); }
  window.addEventListener("pointerup", onUp, { capture: true, signal });
  window.addEventListener("pointercancel", onCancel, { capture: true, signal });
  window.addEventListener("pointermove", checkUp, { capture: true, passive: true, signal });
  window.addEventListener("blur", end, { signal });
  window.addEventListener("pagehide", end, { signal });
  reduced.addEventListener("change", end, { signal });
  document.addEventListener("visibilitychange", checkVisible, { signal });
}

const bottomRevealTimers = new WeakMap<HTMLButtonElement, number>();
export function aimTopGameBottomReveal(button: HTMLButtonElement, clientX?: number) {
  if (button.getAttribute("aria-pressed") === "true") return;
  window.clearTimeout(bottomRevealTimers.get(button));
  bottomRevealTimers.delete(button);
  button.style.removeProperty("--mm-tab-bottom-start");
  if (clientX === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const width = Number.parseFloat(getComputedStyle(button).getPropertyValue("--mm-tab-bottom-width")) || 100;
  const rect = button.getBoundingClientRect();
  if (!rect.width) return;
  // Convert from the whole button to the actual narrower indicator, if configured.
  // A click outside the strip starts at its nearest visible edge.
  const inButton = (clientX - rect.left) / rect.width * 100;
  const start = Math.max(0, Math.min(100, (inButton - (100 - width) / 2) * 100 / width));
  button.style.setProperty("--mm-tab-bottom-start", start + "%");
  bottomRevealTimers.set(button, window.setTimeout(() => {
    button.style.removeProperty("--mm-tab-bottom-start");
    bottomRevealTimers.delete(button);
  }, 460));
}
