import { useState } from "react";
import { Database } from "lucide-react";
import { size } from "./model";
import "./recording-usage.css";

const games = [
  { id: "lol", name: "\u82f1\u96c4\u8054\u76df" },
  { id: "val", name: "\u65e0\u754f\u5951\u7ea6" },
] as const;

export function RecordingUsage({ lol, val, active, onOpen }: {
  lol: number;
  val: number;
  active: boolean;
  onOpen: () => void;
}) {
  const [hovered, setHovered] = useState<(typeof games)[number]["id"]>();
  const total = lol + val;
  let start = 0;
  const segments = games.map(game => {
    const bytes = game.id === "lol" ? lol : val;
    const share = total > 0 ? (bytes / total) * 100 : 0;
    const segment = { ...game, bytes, share, start };
    start += share;
    return segment;
  });
  const highlight = segments.find(segment => segment.id === hovered && segment.bytes > 0);
  const label = "\u5b58\u50a8\u7a7a\u95f4";
  const detail = segments.map(({name, bytes}) => name + " " + size(bytes)).join("\uff0c");
  return (
    <button type="button" className="usage usageBar" aria-label={label + " " + size(total) + "\uff1b" + detail + "\uff1b\u6253\u5f00\u5b58\u50a8\u7ba1\u7406"}
      aria-current={active ? "page" : undefined} title={label + " · " + size(total)}
      onClick={onOpen} onPointerLeave={() => setHovered(undefined)}>
      <Database className="mm-sidebar-storage-glyph" aria-hidden="true" />
      <span className="usageBarHeading">{label}</span>
      <span className="usageBarValue" aria-hidden="true">
        <b className="usageBarTotal">{size(total)}</b>
        <span className="usageBarFace">
          {segments.filter(({ share }) => share > 0).map(({ id, share }) => (
            <span key={id} data-game={id} className="usageBarSegment"
              style={{ flexGrow: share, flexBasis: 0 }}
              onPointerEnter={() => setHovered(id)} onPointerLeave={() => setHovered(undefined)} />
          ))}
          {highlight && <span className="usageBarTip" role="tooltip" data-game={highlight.id}>
          <strong>{highlight.name}</strong>
          <span>{size(highlight.bytes)}{" \u00b7 "}{Math.round(highlight.share)}%</span>
        </span>}
        </span>
      </span>
    </button>
  );
}
