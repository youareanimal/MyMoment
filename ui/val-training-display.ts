import { verifiedValMapKey } from "./val-map-art.ts";
import { valModeIcon } from "./val-mode-icon.ts";

const modes = {
  "val-mode-abilitydraftarena": { label: "Hybrid Robo Agents", key: "val-robot-abilitydraft", description: "Hybrid Robo Agents · 异变轮战代表头像，不代表本场阵营或特工" },
  "val-mode-shootingrange": { label: "战技测试", key: "val-mode-shootingrange", description: "靶场战技测试，未记录本场特工" },
} as const;
// Generic UI symbol, not a game asset or a purported agent portrait.
export const rangeTargetPortrait = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g fill="none" stroke="#fff" stroke-width="3"><circle cx="32" cy="32" r="25"/><circle cx="32" cy="32" r="17"/><circle cx="32" cy="32" r="9"/></g><circle cx="32" cy="32" r="3" fill="#fff"/></svg>');
export type ValTrainingDisplay = typeof modes[keyof typeof modes];
type Row = { game: string; mode?: string; map?: string; hero?: string; heroEn?: string };
const missing = (s?: string) => !s || /^(?:[-—–]+|未记录|未识别|未知|不明|unknown|none|null|n\/a)?$/i.test(s.trim());
const draftMapKey = verifiedValMapKey("AbilityDraft");
export function isValRangeMatch(rows: readonly Row[]): boolean {
  if (!rows.length || rows.some(r => r.game !== "val")) return false;
  const explicit = rows.filter(r => !missing(r.mode));
  return explicit.length > 0 && explicit.every(r => valModeIcon(r.mode)?.key === "val-mode-shootingrange");
}
const missingAgent = (s?: string) => missing(s) || s?.trim().toLowerCase() === "abilitydraftagent";
/** The internal robot sentinel is not a real agent name or asset key. */
export function valAgentFields(row: Pick<Row,"hero"|"heroEn">) {
  return {
    hero: missingAgent(row.hero) ? undefined : row.hero?.trim(),
    heroEn: missingAgent(row.heroEn) ? undefined : row.heroEn?.trim(),
  };
}
export function valRangeResult(row: Row & {start?: unknown; end?: unknown}): {ms?: number} | undefined {
  return isValRangeMatch([row]) ? {ms: rangeDuration(row)} : undefined;
}

/** These round counters are not the two teams' final score in Ability Draft.
 * An explicit queue takes precedence over the map; never classify by agent/art. */
export function isValDraftMatch(rows: readonly Row[]): boolean {
  if (!rows.length || rows.some(r => r.game !== "val")) return false;
  const modes = rows.filter(r => !missing(r.mode));
  if (modes.length) return modes.every(r => valModeIcon(r.mode)?.key === "val-mode-abilitydraftarena");
  const maps = rows.filter(r => !missing(r.map));
  return !!draftMapKey && maps.length > 0 && maps.every(r => verifiedValMapKey(r.map) === draftMapKey);
}

/** Display only: never synthesize an agent, team, result, or source metadata.
 * An unspecified group field is not proof if other clips explicitly disagree. */
export function valTrainingDisplay(rows: readonly Row[]): ValTrainingDisplay | undefined {
  let found: ValTrainingDisplay | undefined;
  for (const row of rows) {
    if (row.game !== "val" || !missingAgent(row.hero) || !missingAgent(row.heroEn)) return;
    if (missing(row.mode)) continue;
    const key = valModeIcon(row.mode)?.key;
    if (key !== "val-mode-abilitydraftarena" && key !== "val-mode-shootingrange") return;
    if (found && found !== modes[key]) return;
    found = modes[key];
  }
  return found;
}

function sessionTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/.test(value)) return;
  // Both timestamps use the same local wall clock. UTC arithmetic avoids browser DST shifts.
  const iso = value.replace(" ", "T") + "Z";
  const t = Date.parse(iso);
  if (Number.isFinite(t) && new Date(t).toISOString() === iso) return t;
}
export function rangeDuration(v: {start?: unknown; end?: unknown}): number | undefined {
  const a = sessionTimestamp(v.start), b = sessionTimestamp(v.end);
  if (a !== undefined && b !== undefined && b >= a) return b - a;
}
