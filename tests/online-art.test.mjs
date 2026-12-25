import { identifiedLolMap, changeLolMapPicture, parseLolMapPictures, selectedLolMapPictureKeys, selectedMapPresentation, lolMapPictureCatalog } from "../ui/lol-map-pictures.ts";
import { isValDraftMatch, isValRangeMatch, rangeDuration, valTrainingDisplay, valAgentFields, valRangeResult } from "../ui/val-training-display.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { artKey, artworkUrl, lolMapId, lolPortraitCode, uniqueArtAliases } from "../ui/online-art.ts";
import { valModeIcon, isValModeIconKey } from "../ui/val-mode-icon.ts";
import { verifiedValMapKey } from "../ui/val-map-art.ts";
import { artworkException, artworkCandidates, artworkHint, artworkPresentation, artworkRequest, artworkRequestId, parseArtworkStatus, transferDetails } from "../ui/artwork-status.ts";
const metadata = (name) => JSON.parse(readFileSync(new URL("../ui/" + name, import.meta.url)));

test("only observed failures or completed fallbacks expose artwork inspection", () => {
  const state=(phase,details={})=>parseArtworkStatus({key:"test-icon",version:8,localOnly:false,revision:1,phase,...details});
  const view=(overrides)=>artworkException({pending:false,ready:true,failed:false,...overrides});
  for(const source of ["tencent","community_dragon","riot","local_cache"])
    assert.equal(view({status:state("ready",{source})}),undefined); // First/unknown provenance, even a cache hit.
  const backup={source:"community_dragon",previousSource:"tencent",previousReason:"not_found"};
  assert.equal(view({status:state("ready",backup)}),"source");
  assert.equal(view({status:state("ready",{...backup,source:"local_cache"})}),"source"); // Only with explicit evidence.
  assert.equal(view({status:state("ready",{source:"tencent",previousSource:"riot"})}),undefined);
  assert.equal(view({status:undefined}),undefined);
  assert.equal(view({used:"默认英雄海报"}),"candidate"); // Selected by real failed-candidate events.
  for(const phase of ["queued","cache","metadata","download","retry"])
    assert.equal(view({pending:true,ready:false,status:state(phase,backup),used:"英雄头像"}),undefined);
  assert.equal(view({ready:false,failed:true}),"failed"); // Decode failure even without native IPC.
  assert.equal(view({ready:false,status:state("failed",{reason:"dns"})}),"failed");
  assert.equal(view({reloadFailed:true}),"failed"); // A working image can survive a failed forced reload.
  assert.equal(view({pending:true,reloadFailed:true}),undefined);
});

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

test("VAL map fixtures use one verified native key across recording IDs and languages", () => {
  const cases = [
    ["224B0A95-48B9-F703-1BD8-67ACA101A61F", "幽邃地窟", "深窟幽境", "Abyss",
      "Infinity", "/Game/Maps/Infinity/Infinity", "ShooterGame/Content/Maps/Infinity/Infinity_PrimaryAsset"],
    ["756DA597-416B-C0F2-F47B-AFBDF28670BC", "天枢云阙", "頂峰亭閣", "Summit",
      "Plummet", "/Game/Maps/Plummet/Plummet", "ShooterGame/Content/Maps/Plummet/Plummet_PrimaryAsset"],
    ["92584FBE-486A-B1B2-9FAA-39B0F486B498", "日落之城", "Sunset",
      "Juliett", "/Game/Maps/Juliett/Juliett"],
    ["D6336A5A-428F-C591-98DB-C8A291159134", "乱次元", "Glitch",
      "HURM_HighTide", "/Game/Maps/HURM/HURM_HighTide/HURM_HighTide"],
    ["A9009649-421F-D5D5-F80C-0CBE02C125BB", "斗牛 1", "Skirmish A", "/Game/Maps/Duel/Duel_1/Skirmish_A"],
    ["DD3A1CD9-41B1-50EA-3BD6-A7BB3C5978BD", "异变轮战", "Gauntlet", "/Game/Maps/AbilityDraft/AbilityDraft"],
    ["EE613EE9-28B7-4BEB-9666-08DB13BB2244", "靶场", "The Range", "/Game/Maps/Poveglia/Range"],
    ["5914D1E0-40C4-CFDD-6B88-EBA06347686C", "RangeV2", "/Game/Maps/PovegliaV2/RangeV2"],
  ];
  for (const [id, ...names] of cases) {
    for (const name of [...names, id, id.toLowerCase()]) {
      assert.equal(verifiedValMapKey(" " + name + " "), "val-map-" + id, name);
    }
  }
  const manifest = metadata("valorant-map-online.json");
  assert.equal(Object.keys(manifest.maps).length, 27);
  assert.equal(Object.keys(manifest.images).length, 22);
  for (const [key, {asset, aliases}] of Object.entries(manifest.maps)) {
    assert.ok(manifest.images[asset], key);
    assert.ok(artworkUrl(key, 0, false), key);
    for (const name of aliases) assert.equal(verifiedValMapKey(name), key, name);
  }
  for (const map of ["测试地图", "附近有条深渊", "Abyss extra", "https://x.invalid/Abyss"])
    assert.equal(verifiedValMapKey(map), undefined);
});

test("the public desktop recording banner requests map art through the native cache", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    mode: "public-release",
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  const previousWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {}, addEventListener() {}, location: { origin: "http://moment.localhost" } };
  try {
    const { matchBannerArtwork, setLocalOnlyArtwork } = await server.ssrLoadModule("/ui/game-art.ts");
    const banner = (map) => matchBannerArtwork("val", "捷风", map, "Jett");
    for (const [fixtures, id] of [
      [["幽邃地窟", "Abyss", "/Game/Maps/Infinity/Infinity", "224b0a95-48b9-f703-1bd8-67aca101a61f"], "224B0A95-48B9-F703-1BD8-67ACA101A61F"],
      [["天枢云阙", "Summit", "/Game/Maps/Plummet/Plummet", "756da597-416b-c0f2-f47b-afbdf28670bc"], "756DA597-416B-C0F2-F47B-AFBDF28670BC"],
    ]) {
      for (const value of fixtures) {
        const art = banner(value);
        assert.equal(art.backdrop, "http://moment.localhost/art/val-map-" + id + "?v=0", value);
        assert.match(art.portrait, /\/art\/val-portrait-ADD6443A-/);
      }
    }
    assert.match(banner("亚海悬城").backdrop, /\/art\/val-map-7EAECC1B-/);
    assert.equal(banner("未来地图 ABC").backdrop, undefined);
    assert.equal(banner("future-map").backdrop, "http://moment.localhost/art/val-map-page-future-map?v=0");
    assert.match(matchBannerArtwork("lol", "暗黑元首", "召唤师峡谷", "Syndra").backdrop, /\/art\/lol-map-11/);
    setLocalOnlyArtwork(true);
    assert.match(banner("天枢云阙").backdrop, /\?v=1&local=1$/);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    await server.close();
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

test("artwork transfer details never invent percentages or expose provider error text", () => {
  const key = artworkRequest("http://moment.localhost/art/lol-centered-skin-777035?v=6&reload=1");
  const progress = parseArtworkStatus({...key,phase:"download",revision:1,source:"tencent",downloadedBytes:128,totalBytes:512});
  assert.equal(transferDetails(progress).percent,25);
  const fallback = parseArtworkStatus({...key,phase:"failed",revision:2,source:"community_dragon",reason:"timeout",
    previousSource:"tencent",previousReason:"not_found",downloadedBytes:128});
  assert.deepEqual(transferDetails(fallback).lines,["当前来源：Community Dragon","腾讯 CDN：素材服务器没有这张图","Community Dragon：连接或下载超时"]);
  const uncertain=parseArtworkStatus({...key,phase:"download",revision:3,source:"https://private",downloadedBytes:128,totalBytes:-1});
  assert.equal(transferDetails(uncertain).percent,undefined);
  assert.deepEqual(transferDetails(uncertain).lines,["已接收 128 B · 总大小未知"]);
});


test("a decoded-but-not-presented transfer does not replace the provenance of the old image", () => {
  const request=artworkRequest("http://moment.localhost/art/lol-centered-skin-777035?v=6&reload=1");
  const status=parseArtworkStatus({...request,phase:"ready",revision:1,source:"community_dragon"});
  assert.equal(transferDetails(status,true).lines[0],"已使用：Community Dragon");
  assert.equal(transferDetails(status,false).lines[0],"本次尝试来源：Community Dragon");
});

test("VAL published evidence labels use the same catalog asset, not a guessed agent ID", async () => {
  const {nationalValEvidence}=await import("../ui/valorant-evidence-names.ts");
  const v={game:"val",hero:"Hush",map:"Jam",mode:"competitive",valorantSources:{hero:"log",map:"log",mode:"log"}};
  assert.deepEqual([nationalValEvidence(v).hero,nationalValEvidence(v).map,nationalValEvidence(v).mode],["遐思","莲华古城","竞技模式"]);
  assert.equal(nationalValEvidence({...v,hero:"Unlisted"}).hero,"Unlisted");
  assert.equal(nationalValEvidence({...v,map:"Unlisted"}).map,"Unlisted");
  assert.equal(nationalValEvidence({...v,game:"lol"}).hero,"Hush");
  assert.equal(nationalValEvidence({...v,valorantSources:undefined}).hero,"Hush");
});

test("VAL uses exact mode identities (including raw archival strings); map/agent names never select a badge", () => {
  const index = metadata("valorant-mode-icons.json");
  const seen = new Set();
  for (const [id, {label, aliases, path, size}] of Object.entries(index)) {
    const key = `val-mode-${id}`;
    assert.match(path, /^(?:shared\/icons\/modes|textures\/icons\/gamemodes)\/[a-z0-9_]+\.png$/);
    assert.ok([128, 256, 512].includes(size));
    for (const alias of [id, label, ...aliases]) {
      const normalized = alias.normalize("NFKC").trim().toLowerCase();
      assert.ok(!seen.has(normalized), `ambiguous mode ${alias}`); seen.add(normalized);
      assert.deepEqual(valModeIcon(` ${alias.toUpperCase()} `), { key, label });
    }
    assert.equal(artworkUrl(key, 4, true), `http://moment.localhost/art/${key}?v=4&local=1`);
  }
  assert.equal(valModeIcon("竞技模式").label, "竞技模式");
  assert.equal(valModeIcon("unrated").label, "普通模式");
  assert.equal(valModeIcon("494b69f1-4e3a-1b03-c2cd-a4875d6e9cb6").label, "普通模式");
  for (const mode of ["standard", "标准", "96bd3920-4f36-d026-2b28-c683eb0bcac5"]) {
    assert.equal(valModeIcon(mode).label, "标准"); // ruleset does not identify a queue
  }
  assert.equal(valModeIcon("abilitydraftarena").label, "异变轮战");
  assert.equal(valModeIcon("shootingrange").label, "靶场");
  for (const raw of [undefined, "", "RangeV2", "AbilityDraft", "AbilityDraftAgent", "射击训练未确认", "val-mode-unrated", "../competitive", "toString"]) {
    assert.equal(valModeIcon(raw), undefined);
  }
  for (const key of ["val-mode-unknown", "val-mode-../foo", "val-mode-__proto__"]) {
    assert.equal(isValModeIconKey(key), false); assert.equal(artworkUrl(key, 0, false), undefined);
  }
});

test("draft score semantics are independent of a named agent and explicit queue overrides map hints", () => {
  const row=(mode,map,game="val")=>({mode,map,game,hero:"Jett"});
  for (const label of ["AbilityDraftArena","异变轮战","异变轮战模式","5d267b43-4c13-c1d7-8462-a29aa7a6bb32"])
    assert.equal(isValDraftMatch([row(label),row(undefined)]),true);
  assert.equal(isValDraftMatch([row(undefined,"/Game/Maps/AbilityDraft/AbilityDraft")]),true);
  for (const rows of [[],[row(undefined,"Ascent")],[row(undefined,"AbilityDraft"),row("竞技模式")],
    [row("能力竞技","AbilityDraft")],[row("AbilityDraftArena","AbilityDraft","lol")],[row("靶场","AbilityDraft")],
    [row("异变轮战"),row("竞技模式")],[row("AbilityDraftAgent")]]) assert.equal(isValDraftMatch(rows),false);
});

test("special-mode representatives need affirmative mode evidence and no real agent in any clip", () => {
  const val=(mode,hero,heroEn)=>({game:"val",mode,hero,heroEn});
  const draft=valTrainingDisplay([val("106cc7b7-444a-14e5-4ac6-5eadb9864b67"," AbilityDraftAgent "),val("",undefined)]);
  assert.deepEqual([draft.label,draft.key],["Hybrid Robo Agents","val-robot-abilitydraft"]);
  assert.equal(valTrainingDisplay([val("异变轮战模式","未知")]),draft);
  const range=valTrainingDisplay([val("shootingrange"),val("靶场","N/A")]);
  assert.deepEqual([range.label,range.key],["战技测试","val-mode-shootingrange"]);
  for(const rows of [[],[{game:"lol",mode:"靶场"}],[val("competitive")],[val("RangeV2")],
    [val("AbilityDraftAgent")],[val("",undefined),{...val(""),map:"靶场"}],
    [val("shootingrange","霓虹")],[val("abilitydraftarena","AbilityDraftAgent","Jett")],
    [val("shootingrange"),val("shootingrange","捷风"),val("shootingrange","霓虹")],
    [val("shootingrange"),val("competitive")],[val("abilitydraftarena"),val("shootingrange")]]) {
    assert.equal(valTrainingDisplay(rows),undefined);
  }
  const input=Object.freeze(val("abilitydraftarena"));
  assert.equal(valTrainingDisplay([input]),draft);
  assert.equal(input.hero,undefined); // Presentation must not populate recordings, searches, or KDA.
  assert.equal(artworkUrl(draft.key,2,true),"http://moment.localhost/art/val-robot-abilitydraft?v=2&local=1");
  assert.equal(artworkUrl(range.key,2,false),"http://moment.localhost/art/val-mode-shootingrange?v=2");
  assert.equal(artworkUrl("val-robot-abilitydraft-red-x",2,false),undefined);
});

test("range session duration uses the recorded interval only, never clip lengths or outcome placeholders",()=>{
 const base={game:"val",mode:"shootingrange",start:"2026-12-01 10:00:00.000",end:"2026-12-01 10:06:06.000"};
 assert.equal(isValRangeMatch([base]),true);
 assert.equal(isValRangeMatch([base,{game:"val"}]),true);
 assert.equal(isValRangeMatch([base,{game:"val",mode:"competitive"}]),false);
 assert.equal(isValRangeMatch([{game:"lol",mode:"shootingrange"}]),false);
 assert.equal(rangeDuration(base),366000);
 assert.equal(rangeDuration({...base,end:""}),undefined);
 assert.equal(rangeDuration({...base,end:"2026-12-01 09:59:59.000"}),undefined);
 assert.equal(rangeDuration({...base,start:"2026-02-30 10:00:00.000"}),undefined);
 assert.equal(rangeDuration({start:"2026-12-01 23:59:59.000",end:"2026-12-02 00:00:01.000"}),2000);
});

test("unknown robot sentinel never overrides a real agent, and standalone range outcomes use session duration", () => {
  assert.deepEqual(valAgentFields({hero:"AbilityDraftAgent",heroEn:"Jett"}),{hero:undefined,heroEn:"Jett"});
  assert.deepEqual(valAgentFields({hero:"捷风",heroEn:" AbilityDraftAgent "}),{hero:"捷风",heroEn:undefined});
  const v={game:"val",mode:"靶场",won:false,start:"2026-12-01 10:00:00.000",end:"2026-12-01 10:06:06.000"};
  assert.deepEqual(valRangeResult(v),{ms:366000});
  assert.deepEqual(valRangeResult({...v,end:undefined}),{ms:undefined});
  assert.equal(valRangeResult({...v,mode:"competitive"}),undefined);
});

test("League map picture choices apply only to exact, linked League maps", () => {
  const cases = [
    ["rift",["11","Map11","召唤师峡谷（经典）","Summoner's Rift","召喚峽谷"]],
    ["abyss",["嚎哭深渊","Howling Abyss","咆哮深淵"]],
    ["butcher",["屠夫之桥","Butcher's Bridge"]],
    ["koeshin",["莲华栈桥","绽灵桥","Koeshin's Crossing"]],
  ];
  for (const [expected, names] of cases) for (const name of names) {
    assert.equal(identifiedLolMap("lol", name, true), expected);
    assert.equal(identifiedLolMap("lol", name, false), undefined);
    assert.equal(identifiedLolMap("val", name, true), undefined);
  }
  for (const map of [undefined, "", "12", "Map12", "ARAM", "普通大乱斗", "海克斯大乱斗", "地图未识别"]) {
    assert.equal(identifiedLolMap("lol", map, true), undefined);
  }
});

test("map picture choices persist independently and only fall back within the identified map", () => {
  const next = changeLolMapPicture(changeLolMapPicture({}, "rift", "lol-map-picture-rift-scene"), "koeshin", "lol-map-picture-koeshin-scene");
  assert.deepEqual(parseLolMapPictures(JSON.stringify({...next, butcher:"lol-map-12", val:"lol-map-11"})), next);
  assert.equal(changeLolMapPicture(next, "rift", "lol-map-12"), next);
  assert.deepEqual(changeLolMapPicture(next,"rift",""), {koeshin:"lol-map-picture-koeshin-scene"});
  assert.deepEqual(parseLolMapPictures("["), {});
  assert.deepEqual(selectedLolMapPictureKeys(next, "rift"), ["lol-map-picture-rift-scene", "lol-map-11"]);
  assert.deepEqual(selectedLolMapPictureKeys(next, "koeshin"), ["lol-map-picture-koeshin-scene","lol-map-picture-koeshin-minimap"]);
  assert.deepEqual(selectedLolMapPictureKeys(next, "abyss"), []);
  assert.deepEqual(selectedLolMapPictureKeys(next, undefined), []);
});

test("all ten League map picture choices use the fixed native request route", () => {
  const keys = Object.values(lolMapPictureCatalog).flatMap(entry => entry.choices.map(x => x.key));
  assert.equal(new Set(keys).size,10);
  for(const key of keys) {
    assert.deepEqual(artworkRequest(artworkUrl(key, 9, false)), {key,version:9,localOnly:false});
    assert.deepEqual(artworkRequest(artworkUrl(key, 9, true)), {key,version:9,localOnly:true});
  }
  for(const key of ["lol-map-picture-12", "lol-map-picture-rift-example.com", "lol-map-picture-../etc", "lol-map-03"]) {
    assert.equal(artworkUrl(key, 9, false), undefined);
  }
});

test("selected map image failures keep a same-map fallback and an explicit retry recovers the first choice", () => {
  const keys = ["scene", "minimap"], initial = selectedMapPresentation(keys,new Set());
  assert.deepEqual(initial,{preferred:"scene", shown:"scene", fallback:undefined});
  const failed = new Set(["scene"]);
  assert.deepEqual(selectedMapPresentation(keys,failed),{preferred:"scene",shown:"minimap",fallback:{label:"同地图备用图片",missed:"scene"}});
  assert.equal(selectedMapPresentation(keys,failed,{input:"previous map",url:"stale"}).shown,"minimap");
  assert.equal(selectedMapPresentation(keys,failed,{input:"scene",url:"scene-reloaded"}).shown,"scene-reloaded");
  assert.equal(selectedMapPresentation(keys,new Set(["scene","scene-reloaded"]),{input:"scene",url:"scene-reloaded"}).shown,"minimap");
  assert.equal(selectedMapPresentation(keys,new Set(keys)).shown,undefined);
});

test("explicit League map choices obey the existing map hide rules", () => {
  const css=readFileSync(new URL("../ui/poster.css",import.meta.url),"utf8");
  assert.match(css,/html\[data-poster-hidden~="mapArt"\] \.shell \.stripe \.matchStripeMapArt,/);
  assert.doesNotMatch(css,/matchStripeMapArt:not\(\[data-selected-lol-map-picture/);
  const inspect=readFileSync(new URL("../ui/artwork-inspection.css",import.meta.url),"utf8");
  assert.match(inspect,/html\[data-poster-hidden~="mapArt"\] \.mmMapInspect \{display:none/);
});
