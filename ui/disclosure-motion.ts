import { useCallback, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent, type TransitionEvent } from "react";

// Keep the box only for its exit transition. Its controls are immediately inert;
// the fading box still intercepts presses instead of clicking whatever is behind it.
export function useDisclosurePresence(open: boolean) {
  const [retained, setRetained] = useState(open);
  const completeExit = useCallback(() => setRetained(false), []);

  useLayoutEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setRetained(false);
      return;
    }
    // Fallback when a route change or a CSS update interrupts transitionend.
    const timer = window.setTimeout(() => setRetained(false), 220);
    return () => window.clearTimeout(timer);
  }, [open, retained]);

  return {
    present: open || retained,
    completeExit,
    finish(event: TransitionEvent<HTMLElement>) {
      if (!open && event.target === event.currentTarget && event.propertyName === "opacity")
        setRetained(false);
    },
    shield(event: SyntheticEvent<HTMLElement>) {
      if (open) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

type TriggerMotionOptions = {
  open: boolean;
  present: boolean;
  anchor: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  scroll: RefObject<HTMLElement | null>;
  keyboardRequested: RefObject<boolean>;
  scope: string;
  completeExit: () => void;
};

const revealedFilter = "inset(0px 0px 0% 0px)";
const concealedFilter = "inset(0px 0px 100% 0px)";

// Reveal from the edge next to the trigger without scaling or moving the panel.
// Keep the current clip and opacity when the direction changes mid-flight.
export function useTriggerDisclosureMotion({
  open, present, anchor, panel, scroll, keyboardRequested, scope, completeExit,
}: TriggerMotionOptions) {
  const running = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const node = panel.current;
    const button = anchor.current;
    const previous = running.current;
    if (!present || !node || !button) {
      previous?.cancel();
      running.current = null;
      if (present && !open) completeExit();
      return;
    }

    // Ctrl+K can invoke an off-screen toolbar without a pointer. Bring its real
    // trigger into view before the reveal and before moving focus.
    if (open && keyboardRequested.current) {
      const b = button.getBoundingClientRect();
      const viewport = scroll.current?.getBoundingClientRect();
      if (b.top < Math.max(0, viewport?.top ?? 0) || b.bottom > Math.min(innerHeight, viewport?.bottom ?? innerHeight))
        button.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }

    const same = previous?.effect instanceof KeyframeEffect
      && previous.effect.target === node && previous.playState !== "idle";
    const visual = same ? getComputedStyle(node) : undefined;
    const currentClip = visual?.clipPath;
    const opacity = visual ? Number(visual.opacity) : open ? 0 : 1;

    previous?.cancel();
    running.current = null;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (!open) completeExit();
      return;
    }

    const from = currentClip && currentClip !== "none" ? currentClip : open ? concealedFilter : revealedFilter;
    const to = open ? revealedFilter : concealedFilter;
    const motion = node.animate(
      [{ opacity, clipPath: from }, { opacity: open ? 1 : 0, clipPath: to }],
      { duration: 160, easing: open ? "cubic-bezier(.22,.72,.27,1)" : "ease-in-out", fill: "both" },
    );
    motion.id = "mm-filter-trigger-motion";
    running.current = motion;
    motion.onfinish = () => {
      if (running.current !== motion) return;
      if (open) {
        motion.cancel();
        running.current = null;
      } else completeExit();
    };
  }, [open, present, anchor, panel, scroll, keyboardRequested, scope, completeExit]);

  useLayoutEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      if (preference.matches && running.current?.playState === "running") running.current.finish();
    };
    preference.addEventListener("change", change);
    return () => {
      preference.removeEventListener("change", change);
      running.current?.cancel();
    };
  }, []);
}
