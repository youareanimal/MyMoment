import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { artKey, artworkUrl, lolMapId, lolPortraitCode, uniqueArtAliases } from "../ui/online-art.ts";
import { artworkCandidates, artworkHint, artworkPresentation, artworkRequest, artworkRequestId, parseArtworkStatus } from "../ui/artwork-status.ts";
const metadata = (name) => JSON.parse(readFileSync(new URL("../ui/" + name, import.meta.url)));

test("only exact native request identity is used; status messages never echo raw errors", () => {
  const local = artworkRequest(artworkUrl("lol-centered-skin-134006", 2, true));
  assert.deepEqual(local, {key: "lol-centered-skin-134006", version: 2, localOnly: true});
  assert.notEqual(artworkRequestId(local), artworkRequestId({...local, localOnly: false}));
  assert.notEqual(artworkRequestId(local), artworkRequestId({...local, version: 3}));
  assert.equal(artworkRequest("https://example.org/art/lol-centered-skin-134006?v=2"), undefined);
  assert.equal(artworkRequest("http://moment.localhost/art/lol-centered-skin-134006?v=2&unknown=yes"), undefined);
  assert.equal(parseArtworkStatus({...local, revision: 2, phase: "unknown"}), undefined);
  const safe = parseArtworkStatus({...local, revision: 6, phase: "failed", reason: "C:/private/10.0.0.1"});
  assert.equal(safe.reason, undefined);
  assert.equal(parseArtworkStatus({...local, revision: 8, phase: "failed", reason: "dns"}).reason, "dns");
});

test("a wide banner with no poster follows the visible Face fallback, without losing failed poster diagnosis", () => {
  const candidates = artworkCandidates("lol", {skin: "skin", base: "base", portrait: "portrait"});
  const {chain, currentSrc} = artworkPresentation(candidates, undefined, "portrait", true, false);
  assert.equal(currentSrc, "portrait");
  assert.equal(chain.length, 3);
  const status = src => src === "portrait" ? {phase: "download"} : {phase: "failed", reason: "not_found"};
  const pending = artworkHint({chain, active: currentSrc, layer: "pending", status});
  assert.equal(pending.title, "正在改用英雄头像 · 正在下载素材");
  const ready = artworkHint({chain, active: currentSrc, layer: "ready", status});
  assert.equal(ready.title, "已改用英雄头像");
  assert.equal(ready.details.length, 2);
  assert.deepEqual(artworkPresentation(candidates, "skin", "portrait", true, true).chain.map(entry => entry.src), ["portrait"]);
});

test("hover labels real progress and keeps successful fallback distinct from total failure", () => {
  const sources = {skin: "skin", base: "base", portrait: "portrait", full: "full", preview: "preview", alternate: "alternate"};
  const chain = artworkCandidates("lol", sources);
  assert.deepEqual(chain.map(entry => entry.src), ["skin", "base", "portrait"]);
  assert.deepEqual(artworkCandidates("lol", {...sources, skin: undefined}).map(entry => entry.src), ["base", "portrait"]);
  assert.deepEqual(artworkCandidates("val", sources).map(entry => entry.src), ["full", "preview", "alternate", "portrait"]);
  assert.deepEqual(artworkCandidates("val", {...sources, full: "portrait"}).map(entry => entry.src), ["portrait", "preview", "alternate"]);
  const status = src => ({skin: {phase: "failed", reason: "not_found"}, base: {phase: "download"},
    portrait: {phase: "failed", reason: "offline_cache_miss"}}[src]);
  assert.equal(artworkHint({chain, active: "skin", layer: "ready", status}), undefined);
  const fallback = artworkHint({chain, active: "base", layer: "pending", status});
  assert.equal(fallback.title, "正在改用默认英雄海报 · 正在下载素材");
  assert.deepEqual(fallback.details, ["皮肤海报：素材服务器没有这张图"]);
  assert.equal(artworkHint({chain, active: "base", layer: "ready", status}).title, "已改用默认英雄海报");
  assert.match(artworkHint({chain, layer: "failed", status}).details.at(-1), /当前设置不联网/);
  for (const [phase, text] of [["queued", "等待素材下载队列"], ["cache", "正在检查本地缓存"],
    ["metadata", "正在读取素材资料"], ["retry", "请求暂缓"]]) {
    const title = artworkHint({chain, active: "skin", layer: "pending", status: () => ({phase})}).title;
    assert.ok(title.includes(text));
    assert.doesNotMatch(title, /%/);
  }
  const deferred = artworkHint({chain, active: "base", layer: "pending",
    status: () => ({phase: "retry", reason: "forbidden"})});
  assert.match(deferred.details.join("\n"), /请求暂缓（素材服务器拒绝请求（HTTP 403））/);
  assert.doesNotMatch(deferred.title, /重试/);
});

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
  assert.equal(artworkUrl("lol-skin-134006", 0, false),
    "http://moment.localhost/art/lol-skin-134006?v=0");
  assert.equal(artworkUrl("lol-centered-Syndra", 0, false),
    "http://moment.localhost/art/lol-centered-Syndra?v=0");
  assert.equal(artworkUrl("lol-centered-skin-134006", 0, false),
    "http://moment.localhost/art/lol-centered-skin-134006?v=0");
  assert.equal(artworkUrl("lol-badge-rift", 0, false),
    "http://moment.localhost/art/lol-badge-rift?v=0");
  assert.equal(artworkUrl("val-agent-miks", 0, false),
    "http://moment.localhost/art/val-agent-miks?v=0");
  assert.equal(artworkUrl("val-map-page-abyss", 0, false),
    "http://moment.localhost/art/val-map-page-abyss?v=0");
  assert.equal(artworkUrl("game-icon-lol", 0, false),
    "http://moment.localhost/art/game-icon-lol?v=0");
  for (const key of ["https://example.org/img", "../library.db", "val-map-a", "lol-map-11?x=1", "lol-portrait-Champion%20Name", "lol-skin-0", "lol-skin-0134006"])
    assert.equal(artworkUrl(key, 0, false), undefined);
});

test("embedded window controls keep their required Tauri permissions", () => {
  const capability = JSON.parse(readFileSync(new URL("../capabilities/main.json", import.meta.url)));
  assert.deepEqual(capability.windows, ["main"]);
  for (const permission of [
    "core:window:allow-start-dragging",
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-close",
  ]) assert.ok(capability.permissions.includes(permission), permission);

  const app = readFileSync(new URL("../ui/main.tsx", import.meta.url), "utf8");
  const rail = readFileSync(new URL("../ui/sidebar-rail.tsx", import.meta.url), "utf8");
  const style = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8");
  assert.match(app, /<header data-tauri-drag-region="deep">/);
  assert.match(app, /className="windowControls"[^>]+data-tauri-drag-region="false"/);
  assert.match(rail, /data-tauri-drag-region="deep"/);
  const controls = style.match(/header \.windowControls \{([^}]+)\}/)?.[1] ?? "";
  const button = style.match(/header \.windowControls button \{([^}]+)\}/)?.[1] ?? "";
  assert.match(controls, /position: absolute;/);
  assert.match(controls, /top: 0;/);
  assert.match(controls, /right: 0;/);
  assert.match(controls, /display: flex;/);
  assert.match(controls, /gap: 0;/);
  assert.match(style, /--window-button-width: 46px;/);
  assert.match(button, /width: var\(--window-button-width\);/);
  assert.match(button, /height: 32px;/);

  // The theme sheet is loaded later. Its desktop and narrow layouts must both
  // reserve the control width without affecting the absolutely anchored box.
  const theme = readFileSync(new URL("../ui/crimson.css", import.meta.url), "utf8");
  const headerRules = [...theme.matchAll(/(?:^|\n)\s*\.shell > \.workspace > header \{([^}]+)\}/g)]
    .map(match => match[1]);
  assert.equal(headerRules.length, 2);
  assert.match(headerRules[0], /position: relative;/);
  for (const rule of headerRules)
    assert.match(rule, /padding: 0 calc\(var\(--window-controls-width\) \+ var\(--header-gap\)\) /);
});

test("LoL map badges route through the native cache and VAL keeps online fallbacks", () => {
  const map = readFileSync(new URL("../ui/match-map.ts", import.meta.url), "utf8");
  assert.match(map, /const RIFT_BADGE = "lol-badge-rift"/);
  assert.match(map, /const ARAM_BADGE = "lol-badge-aram"/);
  const gameArt = readFileSync(new URL("../ui/game-art.ts", import.meta.url), "utf8");
  assert.match(gameArt, /const splashFallback = game === "val" \? \(localSplash \?\? localPortrait\) : localPortrait;/);
  assert.match(gameArt, /splash: online\.splash \?\? \(localSplashEn \?\? splashFallback\)/);
  assert.match(gameArt, /valAgentFallback/);
  assert.match(gameArt, /valMapFallback/);
  const components = readFileSync(new URL("../ui/components.tsx", import.meta.url), "utf8");
  assert.match(components, /import\.meta\.env\.MODE === "public-release"/);
  assert.match(components, /game-icon-" \+ game/);
  const app = readFileSync(new URL("../ui/main.tsx", import.meta.url), "utf8");
  assert.match(app, /poster: current\.game === "lol" \? skinPath \|\| fallback : fallback/);
  assert.doesNotMatch(app, /poster: skin\?\.banner \|\| fallback/);
  for (const file of [
    "../public/game-art/lol/maps/summoners-rift-logo.png",
    "../public/game-art/lol/maps/howling-abyss-logo.png",
  ]) assert.ok(readFileSync(new URL(file, import.meta.url)).length > 1000, file);
  const val = JSON.parse(readFileSync(new URL("../ui/val-art.json", import.meta.url), "utf8"));
  for (const path of new Set(Object.values(val.splash))) {
    assert.ok(path.startsWith("/game-art/val/posters/"), path);
    assert.ok(readFileSync(new URL("../public" + path, import.meta.url)).length > 1000, path);
  }
});
