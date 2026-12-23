import assert from "node:assert/strict";
import { test } from "node:test";
import { canRepairRecording, canPlayRecording, menuFocusIndex, menuPosition, recordingActions } from "../ui/context-menu-model.ts";

const recording = { online: true, hidden: false, issue: "", star: false };

test("recording menus do not offer file, playback, or state changes outside their existing limits", () => {
  assert.deepEqual(recordingActions(recording, true, false), ["play", "show", "star", "organize"]);
  assert.deepEqual(recordingActions({ ...recording, star: true }, true, false), ["play", "show", "unstar", "organize"]);
  assert.deepEqual(recordingActions(recording, false, false), ["play"]);
  assert.deepEqual(recordingActions({ ...recording, online: false }, true, false), ["star", "organize"]);
  assert.deepEqual(recordingActions({ ...recording, issue: "invalid" }, true, false), ["show", "star", "organize"]);
  assert.deepEqual(recordingActions({ ...recording, hidden: true }, true, false), []);
  assert.deepEqual(recordingActions(recording, true, true), ["show", "star", "organize"]);
  assert.deepEqual(recordingActions(recording, false, true), []);
  assert.equal(canPlayRecording({ ...recording, issue: "invalid" }), false);
  assert.equal(canPlayRecording({ ...recording, hidden: true }), false);
});

test("repair only appears for specific missing-moov online local recordings outside multiselect",()=>{
  const damaged={...recording,issue:"缺少 moov"};
  assert.equal(canRepairRecording(damaged),true);
  assert.deepEqual(recordingActions(damaged,true,false),["repair","show","star","organize"]);
  assert.deepEqual(recordingActions(damaged,false,false),[]);
  assert.deepEqual(recordingActions(damaged,true,true),["show","star","organize"]);
  assert.equal(canRepairRecording({...damaged,online:false}),false);
  assert.equal(canRepairRecording({...damaged,hidden:true}),false);
  assert.equal(canRepairRecording(recording),false);
});

test("missing match metadata never disables playback of a valid recording", () => {
  const missing = { ...recording, metadataIssue: "对局信息不完整" };
  assert.equal(canPlayRecording(missing), true);
  assert.ok(recordingActions(missing, true, false).includes("play"));
  assert.equal(canPlayRecording({ ...missing, issue: "缺少 moov" }), false);
});

test("context menus flip at the lower right and clamp even on a small screen", () => {
  const viewport = { left: 0, top: 0, right: 800, bottom: 600 };
  assert.deepEqual(menuPosition(30, 50, 170, 90, viewport), { left: 30, top: 50 });
  assert.deepEqual(menuPosition(795, 595, 170, 90, viewport), { left: 622, top: 502 });
  assert.deepEqual(menuPosition(-4, -5, 170, 90, viewport), { left: 8, top: 8 });
  const tiny = { left: 0, top: 0, right: 92, bottom: 90 };
  assert.deepEqual(menuPosition(91, 86, 76, 74, tiny), { left: 8, top: 8 });
});

test("menu focus wraps and supports Home/End without claiming unrelated keys", () => {
  assert.equal(menuFocusIndex("ArrowDown", 2, 3), 0);
  assert.equal(menuFocusIndex("ArrowUp", 0, 3), 2);
  assert.equal(menuFocusIndex("ArrowUp", -1, 3), 2);
  assert.equal(menuFocusIndex("ArrowDown", -1, 3), 0);
  assert.equal(menuFocusIndex("Home", 2, 3), 0);
  assert.equal(menuFocusIndex("End", 0, 3), 2);
  assert.equal(menuFocusIndex("Escape", 1, 3), undefined);
  assert.equal(menuFocusIndex("ArrowDown", 1, 0), undefined);
});

test("submenu movement toward either child edge stays in the tolerance triangle",async()=>{
 const {aimsAtSubmenu,childMenuPosition}=await import("../ui/context-menu-model.ts");
 const right={left:170,right:330,top:130,bottom:280}, left={left:10,right:170,top:130,bottom:280};
 assert.equal(aimsAtSubmenu({x:110,y:155},{x:136,y:205},right,"right"),true);
 assert.equal(aimsAtSubmenu({x:240,y:155},{x:215,y:195},left,"left"),true);
 assert.equal(aimsAtSubmenu({x:110,y:155},{x:108,y:220},right,"right"),false);
 const row={left:260,right:310,top:30,bottom:60};
 assert.equal(childMenuPosition(row,165,160,{left:0,top:0,right:320,bottom:250}).side,"left");
});

test("sidebar preference is opt-out and affects only the scoped library navigation rows", async () => {
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../ui/sidebar-rail.css",import.meta.url),"utf8");
  const rail=await readFile(new URL("../ui/sidebar-rail.tsx",import.meta.url),"utf8");
  const main=await readFile(new URL("../ui/main.tsx",import.meta.url),"utf8");
  assert.match(rail,/localStorage.getItem\(navLogoKey\) !== "0"/);
  assert.match(css,/\[data-sidebar-nav-logo="hidden"\]\[data-sidebar-collapsed="false"\] \.navScroll button.nav > svg\s*\{ display:none/);
  assert.doesNotMatch(css,/data-sidebar-nav-logo[^{}]+(?:asideFoot|gameTabs|brandVault)/);
  assert.match(main,/p !== "settings" \? "sidebar-navigation"/);
});
