import { isValDraftMatch, isValRangeMatch, rangeDuration, valAgentFields } from "./val-training-display";
import { nationalChampionName, championSearchTerms } from "./champion-names";
import { invoke } from "@tauri-apps/api/core";
export type Game = "lol" | "val";
export type Video = {
  id: number;
  game: Game;
  account: string;
  match: string;
  kind: string;
  path: string;
  size: number;
  mtime: number;
  duration: number;
  w: number;
  h: number;
  issue: string;
  // Missing match metadata is informational and never a media playback error.
  metadataIssue?: string;
  online: boolean;
  hidden: boolean;
  star: boolean;
  collection: string;
  hash: string;
  linked: boolean;
  award: string;
  tags: string[];
  alias: string;
  displayName?: string;
  verifiedRiotId?: string;
  time?: number;
  start?: string;
  end?: string;
  hero?: string;
  historical?: boolean;
  repairProvenance?: string;
  valorantSources?: Record<string, "log" | "index" | "history" | "archivedLog">;
  heroEn?: string;
  // Provider-supplied equipped LoL skin, not inferred from the champion.
  skinId?: number;
  skinBanner?: string;
  skinPortrait?: string;
  skinName?: string;
  skinArtBase?: boolean;
  // Preview fixtures only; real rows never use this field.
  previewSkinNum?: number;
  previewSplash?: string;
  map?: string;
  mode?: string;
  won?: boolean;
  fps?: number;
  kills?: number;
  deaths?: number;
  assists?: number;
  forScore?: number;
  againstScore?: number;
};
export type Recording = {
  game: Game;
  account: string | null;
  accountLabel: string | null;
  scope: "account" | "unattributed";
  write: false;
  reason: string;
  snapshot: null | {
    when: string;
    folder: string;
    enabled: boolean;
    quality: string | null;
    width: number;
    height: number;
    fps: number;
    bitrate: number | null;
    event: boolean | null;
    limit: boolean | null;
    cap: number | null;
    whole: boolean | null;
  };
};
export type Library = {
  collections: string[];
  items: Video[];
  sources: { game: Game; path: string; manual: boolean; online: boolean }[];
  prefs: Record<string, string>;
  moves: {
    id: number;
    game: Game;
    src: string;
    dst: string;
    online: boolean;
    phase: string;
  }[];
};
export type Report = {
  lol_index?:import("./sync-status-model").IndexCounts; val_index?:import("./sync-status-model").IndexCounts;
  total: number;
  linked: number;
  reused: number;
  pending: number;
  warnings: string[];
  offline_sources: number;
  unreadable: number;
};
export const markNames = {
  kill: "击杀",
  death: "死亡",
  double: "双杀",
  triple: "三杀",
  quadra: "四杀",
  penta: "五杀",
};
export type Marker = { ms: number; type: keyof typeof markNames };
export const games = { lol: "英雄联盟", val: "无畏契约" };
export function call<T = unknown>(op: string, ids: number[] = [], value = "") {
  return invoke<T>("action", { payload: { op, ids, value } });
}
export function size(bytes: number) {
  return bytes >= 1073741824
    ? (bytes / 1073741824).toFixed(2) + " GiB"
    : (bytes / 1048576).toFixed(1) + " MiB";
}
export function clock(ms: number) {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600) || null, Math.floor(s / 60) % 60, s % 60]
    .filter((n) => n !== null)
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export const stamp = (v: Video) => v.time || v.mtime;
export const date = (v: Video) =>
  new Date(stamp(v)).toLocaleString("sv-SE").slice(0, 16);
const baseAccount = (v: Video) =>
  v.alias ||
  v.displayName ||
  (v.account ? "账号 · " + v.account.slice(-6).toUpperCase() : "未识别账号");
export const account = (v: Video) => {
  const verified = v.verifiedRiotId;
  return v.game === "lol" && v.account && typeof verified === "string" &&
    /^[^#\p{Cc}\p{Cf}]{1,48}#[A-Za-z0-9]{3,8}$/u.test(verified)
    ? verified
    : baseAccount(v);
};
export const status = (v: Video) =>
  !v.online
    ? "已离线"
    : v.issue
      ? "异常文件"
      : v.linked
        ? "官方关联"
        : v.repairProvenance ? v.repairProvenance
        : v.valorantSources?.match === "log" ? "生成日志关联"
        : v.valorantSources?.match === "archivedLog" ? "历史生成日志关联"
        : v.valorantSources?.match === "history" ? "历史索引关联"
        : v.valorantSources ? "同局资料"
        : v.historical
          ? "历史对局"
          : "仅文件";
export function valorantSourceText(v: Video) {
  if (v.game !== "val" || !v.valorantSources) return "";
  const sources = { index: "当前官方索引", log: "官方录像生成日志", history: "历史官方索引", archivedLog: "先前验证的生成日志" };
  const fields: Record<string,string> = { match: "录像归组", hero: "特工", map: "地图", mode: "模式", kills: "K/D/A", won: "胜负和比分", award: "奖项" };
  return Object.entries(sources).flatMap(([source,label]) => {
    const names = Object.entries(v.valorantSources!).filter(([key,s]) => s === source && fields[key]).map(([key]) => fields[key]);
    return names.length ? [label + "：" + names.join("、")] : [];
  }).join("；");
}
export function heroLabel(v: Pick<Video,"game"|"hero"|"heroEn">) {
  const raw = knownText(v.hero), code = knownText(v.heroEn);
  if (v.game === "val") {
    const agent = valAgentFields(v);
    return agent.hero ?? agent.heroEn;
  }
  return v.game === "lol" ? nationalChampionName(raw, code) : raw ?? code;
}
export const title = (v: Video) => {
  const hero = heroLabel(v);
  return hero
    ? hero + " · " + v.kind
    : v.match
      ? v.kind + " #" + v.match.slice(-6).toUpperCase()
      : v.kind + " · " + date(v).slice(11);
};
export const source = (v: Video, kind: "cover" | "video") =>
  typeof window !== "undefined" && "__mymomentPreview" in window
    ? "/__preview/" + kind + "/" + v.id + "?v=" + v.mtime
    : "http://moment.localhost/" + kind + "/" + v.id + "?v=" + v.mtime;
export const unique = (a: (string | undefined)[]) =>
  Array.from(new Set(a.filter((s): s is string => !!s))).sort((a, b) =>
    a.localeCompare(b, "zh-CN"),
  );
export const summary = (a: Video[]) => a.reduce((n, v) => n + v.size, 0);
export const prefs = {
  account: "",
  from: "",
  to: "",
  hero: "",
  map: "",
  mode: "",
  win: "",
  duration: "",
  status: "",
  tag: "",
  favorite: "",
};
export type Filters = typeof prefs;
export const facetKeys = ["hero", "map", "mode"] as const;
export type FacetKey = (typeof facetKeys)[number];

export function facetValue(v: Video, key: FacetKey) {
  return key === "hero" ? heroLabel(v) : knownText(v[key]);
}

export function testFilter(v: Video, f: Filters, search: string) {
  if (
    (f.account && v.game + v.account !== f.account) ||
    (f.from && date(v).slice(0, 10) < f.from) ||
    (f.to && date(v).slice(0, 10) > f.to)
  )
    return false;
  if (
    facetKeys.some((key) => f[key] && facetValue(v, key) !==
      (key === "hero" && v.game === "lol" ? nationalChampionName(f[key]) : f[key])) ||
    (f.win && (isValRangeMatch([v]) || String(v.won) !== f.win))
  )
    return false;
  if (
    (f.status && status(v) !== f.status) ||
    (f.tag && !v.tags.includes(f.tag)) ||
    (f.favorite && String(v.star) !== f.favorite)
  )
    return false;
  if (
    (f.duration === "1" && v.duration >= 60000) ||
    (f.duration === "2" && (v.duration < 60000 || v.duration >= 300000)) ||
    (f.duration === "3" && v.duration < 300000)
  )
    return false;
  if (!search) return true;
  const s = [
    games[v.game],
    v.game,
    v.account,
    baseAccount(v),
    account(v),
    v.verifiedRiotId,
    v.match,
    v.path,
    v.hero,
    v.heroEn,
    heroLabel(v),
    v.game === "lol" ? championSearchTerms(v.hero, v.heroEn) : "",
    v.map,
    v.mode,
    v.kind,
    v.award,
    ...v.tags,
    v.collection,
    date(v),
    status(v),
  ]
    .join(" ")
    .toLowerCase();
  return search
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((t) => s.includes(t));
}

export type VideoGroup = { key: string; items: Video[] };

export function groupVideos(
  videos: readonly Video[],
  keyOf: (video: Video) => string,
): VideoGroup[] {
  const groups = new Map<string, Video[]>();
  for (const video of videos) {
    const key = keyOf(video);
    const group = groups.get(key);
    if (group) group.push(video);
    else groups.set(key, [video]);
  }
  return Array.from(groups, ([key, items]) => ({ key, items }));
}

export function takeWholeGroups(
  groups: readonly VideoGroup[],
  clipBudget: number,
) {
  let clips = 0;
  let end = 0;
  while (end < groups.length && clips < clipBudget)
    clips += groups[end++].items.length;
  return { groups: groups.slice(0, end), clips };
}

export const accountGroup = (v: Video) => JSON.stringify([v.game, v.account]);

function knownText(v: unknown): string | undefined {
  if (typeof v !== "string") return;
  const label = v.trim();
  if (
    /^(?:[-—–]+|未记录|未识别|未知|不明|unknown|none|null|n\/a)?$/i.test(label)
  )
    return;
  return label;
}

export function matchIdentity(v: Video) {
  const id = knownText(v.match);
  if (!id || !knownText(v.account)) return;
  const synthetic = id.startsWith("local-");
  // An official index can associate recordings even if no original match ID exists.
  if (synthetic && !v.linked && v.repairProvenance!=="修复录像 · 原始官方索引") return;
  // VAL folder UUID casing may differ from the generation task / official index.
  const groupId = v.game === "val" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : id;
  return { id, synthetic, key: JSON.stringify([v.game, v.account, groupId]) };
}

export const matchGroup = (v: Video) =>
  matchIdentity(v)?.key || "video:" + v.id;

function matchTime(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return;
  if (value >= 1_000_000_000 && value < 4_000_000_000) value *= 1000;
  // This is an explicit field in the game index, never the clip's modified time.
  if (value >= 1_000_000_000_000 && value < 4_000_000_000_000) return value;
}

function matchStat(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

/** Match total (our team first), never the player's own kills or a partial pair. */
export function matchScore(v: Video) {
  if ((v.game !== "lol" && v.game !== "val") || isValDraftMatch([v]) || isValRangeMatch([v])) return;
  const ours = matchStat(v.forScore);
  const theirs = matchStat(v.againstScore);
  if (ours !== undefined && theirs !== undefined) return ours + " : " + theirs;
}
export const matchScoreTitle = (game: Game) =>
  game === "lol" ? "双方队伍总击杀 · 我方 : 对方" : "我方 : 对方";

export function matchDetails(items: readonly Video[]) {
  // Don't pick an arbitrary conflicting value, or add up the same score from clips.
  const common = <T>(from: (v: Video) => T | undefined): T | undefined => {
    let value: T | undefined;
    for (const v of items) {
      const candidate = from(v);
      if (candidate === undefined) continue;
      if (value !== undefined && value !== candidate) return;
      value = candidate;
    }
    return value;
  };
  const kda = (["kills", "deaths", "assists"] as const).map((key) =>
    common((v) => matchStat(v[key])),
  );
  const range = isValRangeMatch(items);
  return {
    trainingMs: range ? common(rangeDuration) : undefined,
    time: common((v) => matchTime(v.time)),
    map: common((v) => knownText(v.map)),
    mode: common((v) => knownText(v.mode)),
    hero: common((v) => v.game === "val" ? valAgentFields(v).hero ?? valAgentFields(v).heroEn : knownText(v.hero) ?? knownText(v.heroEn)),
    heroEn: common((v) => v.game === "val" ? valAgentFields(v).heroEn : knownText(v.heroEn)),
    heroLabel: common(heroLabel),
    won: range ? undefined : common((v) => (typeof v.won === "boolean" ? v.won : undefined)),
    // A sibling with no mode must not reintroduce this match's raw round counters.
    score: range || isValDraftMatch(items) ? undefined : common(matchScore),
    kda: !range && kda.some((n) => n !== undefined)
      ? kda.map((n) => (n === undefined ? "—" : String(n))).join(" / ")
      : undefined,
  };
}

/** A row is ranked by recorded match time when available, not by clip duration. */
export function newestMatchGroups(videos: readonly Video[]) {
  return groupVideos(videos, matchGroup)
    .map((group) => {
      const recorded = matchIdentity(group.items[0])
        ? matchDetails(group.items).time
        : undefined;
      const latestFile = group.items.reduce(
        (latest, v) => Math.max(latest, v.mtime),
        0,
      );
      return { ...group, orderTime: recorded ?? latestFile };
    })
    .sort((a, b) => b.orderTime - a.orderTime || a.key.localeCompare(b.key));
}
