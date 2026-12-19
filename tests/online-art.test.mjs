import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { artKey, artworkUrl, lolBadgeUrl, lolMapId, lolPortraitCode, uniqueArtAliases } from "../ui/online-art.ts";
const metadata = (name) => JSON.parse(readFileSync(new URL("../ui/" + name, import.meta.url)));

test("numeric, localized, and canonical LoL champion names map to a single approved CDN asset", () => {
  const index = metadata("lol-art.json");
  const names = uniqueArtAliases(index.portrait, lolPortraitCode);
  for (const name of ["Syndra", "暗黑元首", "134"]) assert.equal(names.get(artKey(name)), "Syndra");
  assert.equal(names.get(artKey("Player#123")), undefined);
  assert.equal(uniqueArtAliases(index.backdrop, lolMapId).get(artKey("召唤师峡谷（经典）")), "11");
  assert.equal(uniqueArtAliases(index.backdrop, lolMapId).get(artKey("嚎哭深渊")), "12");
});

test("VAL official catalog aliases select distinct files and keep unknown assets unknown", () => {
  const index = metadata("valorant-online.json");
  const find = (kind, name) => uniqueArtAliases(index.aliases[kind], (v) => v).get(artKey(name));
  const jett = find("portrait", "捷风");
  assert.equal(jett, find("portrait", "Jett"));
  assert.equal(jett, "val-portrait-ADD6443A-41BD-E414-F6AD-E58D267F4E95");
  const pose = find("splash", "Jett");
  const map = find("map", "亚海悬城");
  assert.notEqual(index.assets[pose][0], index.assets[jett][0]);
  assert.notEqual(index.assets[map][0], index.assets[jett][0]);
  assert.equal(find("map", "Abyss"), undefined); // Not in pinned official catalog.
  for (const [offset, packed, plain, method, hash] of Object.values(index.assets)) {
    assert.ok(offset > 0 && packed > 0 && plain > 0 && offset + packed <= index.size);
    assert.ok(packed <= 12_000_000 && plain <= 12_000_000 && [0, 8].includes(method));
    assert.match(hash, /^[a-f0-9]{64}$/);
  }
});

test("local-only mode still requests cached images but never passes a third-party URL", () => {
  assert.equal(artworkUrl("lol-portrait-Syndra", 3, true),
    "http://moment.localhost/art/lol-portrait-Syndra?v=3&local=1");
  assert.equal(artworkUrl("lol-splash-Syndra", 0, false),
    "http://moment.localhost/art/lol-splash-Syndra?v=0");
  for (const key of ["https://example.org/img", "../library.db", "val-map-a", "lol-map-11?x=1", "lol-portrait-Champion%20Name"])
    assert.equal(artworkUrl(key, 0, false), undefined);
});

test("original mode badges use the desktop cache or the exact browser mirror", () => {
  assert.equal(lolBadgeUrl("aram.png", 3, true, true), "http://moment.localhost/art/lol-badge-aram?v=3&local=1");
  assert.equal(lolBadgeUrl("summoners-rift.png", 0, false, true), "http://moment.localhost/art/lol-badge-rift?v=0");
  assert.equal(lolBadgeUrl("aram.png", 0, true, false), undefined);
  assert.match(lolBadgeUrl("aram.png", 0, false, false), /^https:\/\/raw\.communitydragon\.org\/latest\/.*\/aram\/img\/game-select-icon-active\.png$/);
  assert.match(lolBadgeUrl("summoners-rift.png", 0, false, false), /\/classic_sru\/img\/game-select-icon-active\.png$/);
  assert.equal(artworkUrl("lol-badge-unknown", 0, false), undefined);
});
