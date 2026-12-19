import test from "node:test";
import assert from "node:assert/strict";
import { associateReconnects, readReconnectSession } from "../scripts/recorded-reconnect.mjs";

const OWNER = "1".repeat(8) + "-2222-3333-4444-" + "5".repeat(12);
const OTHER = "6" + OWNER.slice(1);
const ID = "123456789012";
const NEXT = "123456789013";
const at = (h, m, s = 0) => +new Date(2032, 2, 4, h, m, s);
const root = "Z:\\Synthetic\\lolhighlight\\" + OWNER + "\\";
const a = { account: OWNER, game: ID, start: at(21, 0), end: at(21, 17), reconnected: false };
const b = { account: OWNER, game: ID, start: at(21, 17, 30), end: at(21, 27), reconnected: true };
const next = { account: OWNER, game: NEXT, start: at(21, 30), end: at(21, 59), reconnected: false };
const row = (id, details) => ({ id, game: "lol", account: OWNER, match: "", linked: false,
  online: true, hidden: false, issue: "", size: 1000, ...details });
const first = row(1, { path: root + "record\\record20320304-210015.mp4",
  mtime: at(21, 17, 5), duration: 1_010_000, match: ID, linked: true,
  hero: "Synthetic hero", time: a.start, kills: 3 });
const candidate = row(2, { path: root + "record\\record20320304-211740.mp4",
  mtime: at(21, 27, 5), duration: 565_000 });
const clip = (id, time) => row(id, { path: root + ID + "\\highlight" + id + ".mp4",
  mtime: time, duration: 15_000, match: ID, linked: true, hero: "Synthetic hero", kills: 3 });
const follow = row(5, { path: root + "record\\record20320304-213010.mp4",
  mtime: at(21, 59, 5), duration: 1_735_000, match: NEXT, linked: true });
const yes = () => true;

test("explicit local account, GameID and reconnection in chronological plaintext session", () => {
  const folder = "2032-03-04T21-17-30";
  const file = folder + "_r3dlog.txt";
  const lines = [
    "000000.771| ALWAYS|  GSD| GameID(" + ID + ")",
    "000002.002| ALWAYS| ROST| CONNECTION READY | **LOCAL** PUUID(" + OWNER + ")",
    "000002.002| ALWAYS| ROST| CONNECTION READY | Other PUUID(" + OTHER + ")",
    "000004.986| ALWAYS| FLOW| Received Game Start Packet.",
    "000004.987| ALWAYS| CONN| Local Player has received reconnection confirmation.",
    "000570.001| ALWAYS| FLOW| LCU Game End Status: GAMEFLOW_EVENT.GAME_EXIT_EARLY Result: 200: SUCCESS",
  ];
  const read = (text = lines.join("\r\n"), name = file, end = b.end) => readReconnectSession(text, folder, name, end);
  assert.deepEqual(read(), { ...b, closed: true });
  assert.equal(read(lines.join("\n").replace("**LOCAL**", "not local")), undefined);
  assert.equal(read(lines.join("\n") + "\n000571.123| ALWAYS| GSD| GameID=" + NEXT), undefined);
  assert.equal(read(lines.join("\n").replace("Received Game Start Packet.", "Startup only")), undefined);
  assert.equal(read(lines.join("\n").replace("Local Player", "Remote Player")).reconnected, false);
  assert.equal(read(lines.join("\n"), "unrelated_r3dlog.txt"), undefined);
  assert.equal(read(lines.join("\n"), file, at(22, 0)), undefined);
});

test("two separate native segments and both clips group under one exact ID", () => {
  const items = [clip(4, at(21, 27, 10)), candidate, clip(3, at(21, 17, 8)), first, follow];
  const grouped = associateReconnects(items, [a, b, { ...b }, next], yes);
  assert.deepEqual(grouped.filter(v => v.match === ID).map(v => v.id), [4, 2, 3, 1]);
  assert.equal(grouped.find(v => v.id === 5).match, NEXT);
  assert.equal(grouped[1].linked, false);
  assert.equal(grouped[1].hero, "Synthetic hero");
  assert.equal(grouped[1].kills, 3);
  assert.equal(grouped[1].duration, candidate.duration);
  assert.equal(candidate.match, "");
});

test("an indexed later segment can anchor an unindexed initial segment", () => {
  const missingFirst = { ...first, match: "", linked: false };
  const knownLater = { ...candidate, match: ID, linked: true };
  assert.equal(associateReconnects([missingFirst, knownLater], [a, b], yes)[0].match, ID);
  assert.equal(associateReconnects([missingFirst, clip(3, at(21, 27, 10))], [a, b], yes)[0].match, ID);
});

test("a clock match cannot override missing, foreign, conflicting or ambiguous evidence", () => {
  for (const sessions of [
    [], [a], [b], [a, { ...b, game: NEXT }], [a, { ...b, account: OTHER }],
    [a, { ...b, reconnected: false }], [a, b, { ...b, game: NEXT }],
    [a, b, { ...a, game: NEXT }], [a, { ...b, start: a.end - 1 }],
  ]) assert.equal(associateReconnects([first, candidate], sessions, yes)[1].match, "");
  assert.equal(associateReconnects([first, candidate], [a, b], v => v.id !== first.id)[1].match, "");
  assert.equal(associateReconnects([first, candidate], [a, b], v => v.id !== candidate.id)[1].match, "");
  assert.equal(associateReconnects([first, { ...candidate, path: candidate.path.replace(OWNER, OTHER) }], [a, b], yes)[1].match, "");
  assert.equal(associateReconnects([first, { ...candidate, duration: 5 }], [a, b], yes)[1].match, "");
  assert.equal(associateReconnects([first, { ...candidate, match: NEXT }], [a, b], yes)[1].match, NEXT);
});

const normalSession = { ...a, closed: true, reconnected: false };
const full = { ...first, match: "", linked: false, kind: "独立录制", w: 1920, h: 1080 };
const freshClip = { ...clip(8, at(21, 17, 8)), linked: false, w: 1920, h: 1080,
  path: root + ID + "\\" + "1".repeat(32) + ".mp4" };
const native = () => root.slice(0, -1);
const normal = (rows, fact = normalSession, proof = yes, source = native) =>
  associateReconnects(rows, Array.isArray(fact) ? fact : [fact], proof, source);

test("normal single-session full capture uses its own game log and explicit native clip", () => {
  const result = normal([full, freshClip, follow], [normalSession, next]);
  assert.equal(result[0].match, ID);
  assert.equal(result[0].linked, false);
  assert.equal(result[0].duration, full.duration);
  assert.equal(result[0].kills, freshClip.kills);
  assert.equal(result[2].match, NEXT);
  assert.equal(full.match, "");
});

test("complete-session rule applies to a second match ID and is not a one-off", () => {
  const n = { ...next, closed: true };
  const record = { ...follow, match: "", linked: false, w: 1920, h: 1080 };
  const anchor = { ...freshClip, id: 9, match: NEXT, mtime: at(21, 59, 8),
    path: root + NEXT + "\\" + "2".repeat(32) + ".mp4" };
  const result = normal([record, anchor, full, freshClip], [normalSession, n]);
  assert.deepEqual(result.map(v => v.match), [NEXT, NEXT, ID, ID]);
});

test("normal captures do not follow adjacent, overlapping, foreign or unproven sessions", () => {
  for (const sessions of [
    [], [next], [{ ...normalSession, game: NEXT }], [{ ...normalSession, account: OTHER }],
    [{ ...normalSession, closed: false }], [{ ...normalSession, reconnected: true }],
    [normalSession, { ...normalSession, game: NEXT, start: at(21, 8), end: at(21, 17, 45) }],
    [normalSession, { ...normalSession, start: at(23, 0), end: at(23, 18) }],
  ]) assert.equal(normal([full, freshClip], sessions)[0].match, "");
  assert.equal(normal([full, { ...freshClip, mtime: next.end, match: NEXT }])[0].match, "");
  assert.equal(normal([full, { ...freshClip, account: OTHER }])[0].match, "");
  assert.equal(normal([full, { ...freshClip, path: freshClip.path.replace("Synthetic", "Archive") }])[0].match, "");
});

test("normal captures require unmodified full file and confirmed native clip, not a short cut", () => {
  assert.equal(normal([full])[0].match, "");
  assert.equal(normal([full, freshClip], normalSession, yes, () => undefined)[0].match, "");
  assert.equal(normal([full, freshClip], normalSession, v => v.id !== freshClip.id)[0].match, "");
  assert.equal(normal([full, freshClip], normalSession, (_, start) => !start)[0].match, "");
  assert.equal(normal([{ ...full, duration: 30_000 }, freshClip])[0].match, "");
  assert.equal(normal([{ ...full, duration: 0 }, freshClip])[0].match, "");
  assert.equal(normal([{ ...full, h: 0 }, freshClip])[0].match, "");
  assert.equal(normal([full, { ...freshClip, duration: 0 }])[0].match, "");
  assert.equal(normal([full, { ...freshClip, path: root + ID + "\\manual-export.mp4" }])[0].match, "");
});
