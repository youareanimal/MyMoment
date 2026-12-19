// LoL session grouping is display-only. A log's local PUUID and GameID
// identify it. Clock intervals only associate a file with an identified session.
import { win32 as path } from "node:path";

const SECOND = 1000;
const MAX_SESSION = 3 * 60 * 60 * SECOND;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const account = value => typeof value === "string" && UUID.test(value) ? value.toLowerCase() : "";
const gameId = value => typeof value === "string" && /^\d{5,18}$/.test(value) ? value.replace(/^0+/, "") : "";
const validTime = value => Number.isSafeInteger(value) && value > 0;

function localTime(y, m, d, h, n, s) {
  const a = [y, m, d, h, n, s].map(Number);
  const [year, month, day, hour, minute, second] = a;
  if (year < 2000 || year > 2199) return;
  const t = new Date(year, month - 1, day, hour, minute, second);
  const fields = date => [date.getFullYear(), date.getMonth() + 1, date.getDate(),
    date.getHours(), date.getMinutes(), date.getSeconds()];
  const same = date => fields(date).every((v, i) => v === a[i]);
  if (!same(t)) return;
  // Refuse repeated local clock times where a DST transition makes ordering uncertain.
  for (const delta of [-3 * 3600 * SECOND, 3 * 3600 * SECOND]) {
    const nearby = new Date(+t + delta);
    const other = new Date(+t + (nearby.getTimezoneOffset() - t.getTimezoneOffset()) * 60 * SECOND);
    if (+other !== +t && same(other)) return;
  }
  return +t;
}

export function readReconnectSession(text, folder, filename, mtime) {
  const date = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})$/.exec(folder);
  if (!date || filename !== folder + "_r3dlog.txt" || !Number.isFinite(mtime)) return;
  const start = localTime(...date.slice(1)), end = Math.floor(mtime);
  if (!validTime(start) || end <= start || end - start > MAX_SESSION) return;

  let owner = "", match = "", joined = false, reconnected = false, closed = false, elapsed = 0;
  for (const line of text.split("\n")) {
    if (line.length > 16384) continue;
    const prefix = /^(\d{1,6})\.(\d{3})\|/.exec(line);
    if (!prefix) continue;
    elapsed = Math.max(elapsed, Number(prefix[1]) * SECOND + Number(prefix[2]));
    const fields = line.split("|");
    const tag = fields[2]?.trim();
    if (tag === "FLOW" && line.includes("Received Game Start Packet.")) joined = true;
    // This acknowledges session closure, not a victory or a real disconnect.
    // The client can emit GAME_EXIT_EARLY even after a full normal game.
    if (tag === "FLOW" && /^LCU Game End Status: GAMEFLOW_EVENT\.\w+ Result: 200: SUCCESS$/.test(fields[3]?.trim() ?? "")) closed = true;
    if (tag === "CONN" && fields[3]?.trim() === "Local Player has received reconnection confirmation.") reconnected = true;
    if (tag === "ROST" && line.includes("CONNECTION READY") && line.includes("**LOCAL**")) {
      const value = account(/\bPUUID\(([A-Za-z0-9_-]{8,128})\)/.exec(line)?.[1]);
      if (!value || owner && owner !== value) return;
      owner = value;
    }
    if (["GSD", "CONN", "GameStartData"].includes(tag) || tag?.startsWith("GameStartData::GameID=")) {
      for (const found of line.matchAll(/\bGameID[=(](\d{5,18})(?=[^\d]|$)/g)) {
        const value = gameId(found[1]);
        if (!value || match && value !== match) return;
        match = value;
      }
    }
  }
  if (!owner || !match || !joined || Math.abs(end - start - elapsed) > 60 * SECOND) return;
  return { account: owner, game: match, start, end, reconnected, closed };
}

function videoOwner(row) {
  const owner = account(row.account);
  // Restrict to identifiable local native LoL recording folders.
  if (!owner || row.game !== "lol" || row.online !== true || row.hidden || row.issue ||
      !validTime(row.mtime) || !Number.isSafeInteger(row.size) || row.size <= 0 ||
      typeof row.path !== "string" || !/^[A-Za-z]:[\\/]/.test(row.path) ||
      row.path.slice(2).includes(":") || row.path.split(/[\\/]/).includes("..") ||
      !/\.mp4$/i.test(row.path) || account(path.basename(path.dirname(path.dirname(row.path)))) !== owner) return "";
  return owner;
}

function nativeRecordStart(v) {
  if (path.basename(path.dirname(v.path)).toLowerCase() !== "record") return;
  const m = /^record(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.mp4$/i.exec(path.basename(v.path));
  if (!m || !validTime(v.duration)) return;
  const start = localTime(...m.slice(1));
  if (!validTime(start) || v.mtime <= start || Math.abs(v.mtime - start - v.duration) > 30 * SECOND) return;
  return start;
}

const wholeCapture = (v, start, s) =>
  start >= s.start - 3 * SECOND && start <= s.start + 120 * SECOND &&
  start < s.end && v.mtime >= s.end - 60 * SECOND && v.mtime <= s.end + 45 * SECOND;

function unique(items, predicate) {
  let hit;
  for (const item of items) {
    if (!predicate(item)) continue;
    if (hit) return;
    hit = item;
  }
  return hit;
}

function reconnectPair(a, b) {
  if (a === b || a.account !== b.account || a.game !== b.game) return false;
  const [earlier, later] = a.start < b.start ? [a, b] : [b, a];
  return later.reconnected && earlier.end <= later.start;
}

// Native sources come from the library's auto-discovery, not from a filename or
// an editable label. Check the exact shared source and physical account folder.
function nativeLocation(v, sourceFor) {
  const source = sourceFor(v);
  if (typeof source !== "string" || !/^[A-Za-z]:[\\/]/.test(source) || source.slice(2).includes(":") ||
      source.split(/[\\/]/).includes("..")) return "";
  const root = path.resolve(path.dirname(path.dirname(v.path))).toLowerCase();
  const normalizedSource = path.resolve(source).toLowerCase();
  if (normalizedSource !== root && normalizedSource !== path.dirname(root)) return "";
  return JSON.stringify([normalizedSource, root]);
}

function nativeClip(v) {
  return /^\d{12}$/.test(v.match) && path.basename(path.dirname(v.path)) === v.match &&
    /^[0-9a-f]{32}\.mp4$/i.test(path.basename(v.path)) && validTime(v.duration) && v.w > 0 && v.h > 0;
}

function fullNormalCapture(v, start, session, peers) {
  return session.closed === true && session.reconnected === false && v.w > 0 && v.h > 0 &&
    v.duration >= 60 * SECOND && v.mtime >= session.end - 6 * SECOND &&
    Math.abs(v.mtime - start - v.duration) <= 8 * SECOND &&
    !peers.some(s => s !== session &&
      (s.game === session.game || (s.start < v.mtime && s.end > start)));
}

const matchFields = ["time", "hero", "heroEn", "map", "mode", "won", "kills", "deaths", "assists", "forScore", "againstScore"];

export function associateReconnects(items, sessions, verify, sourceFor = () => undefined) {
  const index = new Map(), trusted = new Map(), nativeClips = new Map(), checked = new Map();
  const confirmed = row => {
    if (!checked.has(row)) checked.set(row, verify(row));
    return checked.get(row);
  };
  const seen = new Set();
  for (const s of sessions) {
    // Multiple configured install roots can expose the very same session.
    // Coalesce only identical facts; conflicting observations remain ambiguous.
    const key = JSON.stringify([s.account, s.game, s.start, s.end, s.reconnected, s.closed]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!index.has(s.account)) index.set(s.account, []);
    index.get(s.account).push(s);
  }
  if (index.size === 0) return items;
  for (const v of items) {
    const owner = videoOwner(v), mid = gameId(v.match);
    if (!owner || !mid || !index.has(owner)) continue;
    const key = JSON.stringify([owner, mid]);
    if (nativeClip(v)) {
      const location = nativeLocation(v, sourceFor);
      if (location) {
        if (!nativeClips.has(key)) nativeClips.set(key, []);
        nativeClips.get(key).push({ v, location });
      }
    }
    if (v.linked !== true) continue;
    const start = nativeRecordStart(v);
    const underMatchFolder = path.basename(path.dirname(v.path)) === v.match;
    const session = unique(index.get(owner), s => validTime(start) ? wholeCapture(v, start, s) :
      underMatchFolder && v.mtime >= Math.max(s.start, s.end - 120 * SECOND) && v.mtime <= s.end + 120 * SECOND);
    if (!session || session.game !== mid) continue;
    if (!trusted.has(key)) trusted.set(key, []);
    trusted.get(key).push({ v, session });
  }
  return items.map(v => {
    const owner = videoOwner(v);
    if (!owner || v.match || v.linked || !index.has(owner)) return v;
    const start = nativeRecordStart(v);
    if (!validTime(start)) return v;
    const peers = index.get(owner);
    const session = unique(peers, s => wholeCapture(v, start, s));
    if (!session) return v;
    const key = JSON.stringify([owner, session.game]);
    let anchors = (trusted.get(key) ?? [])
      .filter(a => a.v.account === v.account && reconnectPair(session, a.session) && confirmed(a.v));
    if (anchors.length > 0) {
      if (!confirmed(v)) return v;
    } else {
      // A regular full-session recording can be identified even when the
      // client mirror has not imported it. Require a separate native clip
      // explicitly stored under the log's GameID, not just a nearby video.
      if (!fullNormalCapture(v, start, session, peers)) return v;
      const location = nativeLocation(v, sourceFor);
      if (!location) return v;
      anchors = (nativeClips.get(key) ?? []).filter(a => a.v.account === v.account &&
        a.location === location && a.v.match === session.game &&
        a.v.mtime >= Math.max(session.start,session.end - 15 * SECOND) &&
        a.v.mtime <= session.end + 90 * SECOND && confirmed(a.v));
      if (!anchors.length || !verify(v, start)) return v;
    }
    const ids = new Set(anchors.map(a => a.v.match));
    if (ids.size !== 1) return v;
    // Only propagate non-conflicting match metadata; never copy allied clip
    // markers, media properties or the official-association flag.
    const merged = { ...v, match: anchors[0].v.match };
    for (const field of matchFields) {
      const values = new Set(anchors.map(a => a.v[field]).filter(x => x !== undefined && x !== null && x !== ""));
      if (values.size === 1 && merged[field] == null) merged[field] = [...values][0];
    }
    return merged;
  });
}
