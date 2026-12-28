import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  estimateMatchHeight,
  rowAt,
  rowOffsets,
  windowRange,
} from "./library-window";

type Row = { key: string; day: boolean; clips: number };
type Metrics = {
  width: number;
  height: number;
  spacing: number;
  font: number;
  short: boolean;
};
// Recent measurements survive game switches, but are scoped to the actual
// width, spacing, expanded clip count and day header. Bound memory usage.
const measured = new Map<string, number>();
const maxMeasurements = 6000;
function remember(key: string, height: number) {
  measured.delete(key);
  measured.set(key, height);
  if (measured.size > maxMeasurements)
    measured.delete(measured.keys().next().value!);
}
const defaults: Metrics = {
  width: 1200,
  height: 850,
  spacing: 1,
  font: 1,
  short: false,
};
const sameMetrics = (a: Metrics, b: Metrics) =>
  a.width === b.width &&
  a.height === b.height &&
  a.spacing === b.spacing &&
  a.font === b.font &&
  a.short === b.short;

/** Keep only viewport + one screen either side mounted. Match state remains
 * in App; the unmounted rows still contribute to the real scroll extent. */
export function VirtualMatchList({
  rows,
  render,
  restoreTop,
}: {
  rows: readonly Row[];
  render: (index: number) => ReactNode;
  restoreTop?: number;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState(defaults);
  const [range, setRange] = useState<readonly [number, number]>([0, 20]);
  const [revision, setRevision] = useState(0);
  const [focused, setFocused] = useState<string>();
  const initialTop = useRef(restoreTop);
  const cacheKeys = useMemo(
    () =>
      rows.map((row) =>
        JSON.stringify([
          row.key,
          row.day,
          row.clips,
          metrics.width,
          metrics.spacing,
          metrics.font,
          metrics.short,
        ]),
      ),
    [rows, metrics],
  );
  const offsets = useMemo(
    () =>
      rowOffsets(
        rows.map(
          (row, i) =>
            measured.get(cacheKeys[i]) ??
            estimateMatchHeight(
              row.clips,
              row.day,
              metrics.width,
              metrics.spacing,
              metrics.font,
              metrics.short,
            ),
        ),
      ),
    [rows, cacheKeys, metrics, revision],
  );
  const correction = useRef<
    | { index: number; key: string; within: number; scrollTop: number }
    | undefined
  >(undefined);
  const latest = useRef({ offsets, cacheKeys, metrics, rows });
  latest.current = { offsets, cacheKeys, metrics, rows };

  useLayoutEffect(() => {
    const el = list.current,
      root = el?.closest("main");
    if (!el || !root) return;
    let frame = 0;
    const getTop = () =>
      root.getBoundingClientRect().top +
      root.clientTop -
      el.getBoundingClientRect().top;
    function update() {
      frame = 0;
      if (!el!.isConnected) return;
      const style = getComputedStyle(el!);
      const next = {
        width: el!.clientWidth,
        height: root!.clientHeight,
        spacing: parseFloat(style.getPropertyValue("--mm-spacing")) || 1,
        font: parseFloat(style.getPropertyValue("--mm-font")) || 1,
        short: innerHeight <= 790,
      };
      const state = latest.current;
      if (!sameMetrics(next, state.metrics)) setMetrics(next);
      // On initial mount the parent restores scroll in its layout effect.
      // Compute the destination window before the first paint as well.
      const top =
        getTop() +
        (initialTop.current === undefined
          ? 0
          : initialTop.current - root!.scrollTop);
      const [a, b] = windowRange(state.offsets, top, next.height);
      setRange((old) => (old[0] === a && old[1] === b ? old : [a, b]));
    }
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          initialTop.current = undefined;
          update();
        });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    observer.observe(el);
    root.addEventListener("scroll", schedule, { passive: true });
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      root.removeEventListener("scroll", schedule);
    };
  }, []);

  useLayoutEffect(() => {
    const el = list.current,
      root = el?.closest("main");
    if (!el || !root) return;
    const saved = correction.current;
    correction.current = undefined;
    const top = () =>
      root.getBoundingClientRect().top +
      root.clientTop -
      el.getBoundingClientRect().top;
    if (
      saved &&
      root.scrollTop === saved.scrollTop &&
      rows[saved.index]?.key === saved.key
    )
      root.scrollTop += offsets[saved.index] + saved.within - top();
    const updateRange = () => {
      const [a, b] = windowRange(
        offsets,
        top() +
          (initialTop.current === undefined
            ? 0
            : initialTop.current - root.scrollTop),
        root.clientHeight,
      );
      setRange((old) => (old[0] === a && old[1] === b ? old : [a, b]));
    };
    updateRange();
    // Observe untransformed flow-root wrappers, not animated card boxes.
    // ResizeObserver batches image/grid/expansion height changes.
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      const viewTop = top(),
        anchor = rowAt(offsets, Math.max(0, viewTop));
      for (const entry of entries) {
        const node = entry.target as HTMLElement,
          i = Number(node.dataset.windowIndex);
        const key = cacheKeys[i];
        if (
          !key ||
          node.dataset.windowKey !== rows[i]?.key ||
          !node.isConnected
        )
          continue;
        const height = node.getBoundingClientRect().height;
        if (
          height <= 0 ||
          Math.abs(
            (measured.get(key) ?? offsets[i + 1] - offsets[i]) - height,
          ) < 0.25
        )
          continue;
        remember(key, height);
        changed = true;
      }
      if (changed) {
        if (viewTop >= 0 && anchor < rows.length)
          correction.current = {
            index: anchor,
            key: rows[anchor].key,
            within: viewTop - offsets[anchor],
            scrollTop: root.scrollTop,
          };
        setRevision((r) => r + 1);
      }
    });
    for (const child of el.children)
      if ((child as HTMLElement).dataset.windowKey !== undefined) observer.observe(child);
    return () => observer.disconnect();
  }, [offsets, range, focused, cacheKeys, rows]);

  const indices = Array.from(
    { length: Math.max(0, Math.min(rows.length, range[1]) - range[0]) },
    (_, i) => range[0] + i,
  );
  const pinned = focused ? rows.findIndex((row) => row.key === focused) : -1;
  if (pinned >= 0 && !indices.includes(pinned)) indices.push(pinned);
  indices.sort((a, b) => a - b);
  return (
    <div
      ref={list}
      className="virtualMatchList"
      data-window-total={rows.length}
      onFocusCapture={(e) =>
        setFocused(
          (e.target as HTMLElement).closest<HTMLElement>("[data-window-key]")
            ?.dataset.windowKey,
        )
      }
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(undefined);
      }}
    >
      {/* Mounted rows participate in real layout. A height animation must push
          its neighbors in the same frame, not wait for ResizeObserver and a
          React render to update every absolute top coordinate. Only the
          unmounted intervals use estimated spacer heights. The keyed row
          fragments also preserve the focused row when it leaves/rejoins the
          main window. */}
      {indices.map((i, n) => {
        const previous = n ? indices[n - 1] + 1 : 0;
        const gap = offsets[i] - offsets[previous];
        return (
          <Fragment key={rows[i].key}>
            {gap > 0 && <div aria-hidden="true" className="virtualMatchSpacer" style={{ height: gap }} />}
            <div
              className="virtualMatchRow"
              data-window-index={i}
              data-window-key={rows[i].key}
            >
              {render(i)}
            </div>
          </Fragment>
        );
      })}
      <div aria-hidden="true" className="virtualMatchSpacer" style={{
        height: offsets[offsets.length - 1] - offsets[indices.length ? indices[indices.length - 1] + 1 : 0],
      }} />
    </div>
  );
}
