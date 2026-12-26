import assert from "node:assert/strict";
import { test } from "node:test";
import { repairableRecordingIds, canRepairRecording, canPlayRecording, menuFocusIndex, menuPosition, recordingActions } from "../ui/context-menu-model.ts";

import { canUseRepairResult, repairResultSelection, repairResultCounts } from "../ui/repair-result-model.ts";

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

test("sidebar icon modes preserve v1 choices and affect only expanded library navigation", async () => {
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../ui/sidebar-rail.css",import.meta.url),"utf8");
  const rail=await readFile(new URL("../ui/sidebar-rail.tsx",import.meta.url),"utf8");
  const main=await readFile(new URL("../ui/main.tsx",import.meta.url),"utf8");
  assert.match(rail,/sidebarLogoModeFromStorage\(localStorage.getItem\(navLogoKey\)\)/);
  assert.match(rail,/ResizeObserver/);
  assert.match(main,/label:"始终显示"/);
  assert.match(main,/label:"仅折叠时显示"/);
  assert.match(main,/label:"自适应显示"/);
  assert.match(css,/\[data-sidebar-nav-logo="hidden"\]\[data-sidebar-collapsed="false"\] \.navScroll button.nav > svg\s*\{ display:none/);
  assert.doesNotMatch(css,/data-sidebar-nav-logo[^{}]+(?:asideFoot|gameTabs|brandVault)/);
  assert.match(main,/p !== "settings" \? "sidebar-navigation"/);
});


test("adaptive sidebar icons use actual hypothetical text width and preserve compact rail",async()=>{
  const {sidebarLogoModeFromStorage,showSidebarLogos}=await import("../ui/sidebar-nav-logo.ts");
  assert.equal(sidebarLogoModeFromStorage(null),"auto");
  assert.equal(sidebarLogoModeFromStorage("1"),"always");
  assert.equal(sidebarLogoModeFromStorage("0"),"collapsed");
  assert.equal(sidebarLogoModeFromStorage("auto"),"auto");
  const row={width:140,text:80,icon:18,count:18,gap:10,hasCount:true};
  assert.equal(showSidebarLogos("auto",false,[row]),true);
  assert.equal(showSidebarLogos("auto",false,[{...row,width:128}]),false);
  assert.equal(showSidebarLogos("auto",false,[{...row,count:32}]),false);
  assert.equal(showSidebarLogos("always",false,[{...row,width:80}]),true);
  assert.equal(showSidebarLogos("collapsed",false,[row]),false);
  assert.equal(showSidebarLogos("collapsed",true,[row]),true);
  assert.equal(showSidebarLogos("auto",true,[{...row,width:40}]),true);
});

test("batch deletion is available for online abnormal recordings; offline only removes recoverable records",async()=>{
  const {readFile}=await import("node:fs/promises");
  const main=await readFile(new URL("../ui/main.tsx",import.meta.url),"utf8");
  assert.match(main,/const canRecycle = \(v: Video\) => v.online && !v.hidden;/);
  assert.match(main,/run\("trash", selection\)/);
  assert.match(main,/page === "offline" \? \([\s\S]*?移除离线记录/);
  assert.match(main,/自动删除重复录像/);
});

test("batch repair sends only eligible unique IDs, including more than 500 valid recordings",()=>{
  const unavailable=Array.from({length:500},(_,id)=>({...recording,id,issue:"invalid"}));
  const damaged={...recording,id:500,issue:"缺少 moov"};
  assert.deepEqual(repairableRecordingIds([...unavailable,damaged,damaged,
    {...damaged,id:501,online:false},{...damaged,id:502,hidden:true}]),[500]);
  const many=Array.from({length:1001},(_,id)=>({...damaged,id}));
  assert.deepEqual(repairableRecordingIds(many),many.map(x=>x.id));
});
test("only a registered, currently displayed repair result has a selectable identity",()=>{
  const base={id:1,name:"damaged.mp4",detail:"a.mp4",status:"success",resultToken:"a".repeat(64)};
  const unregistered={...base,id:2,status:"exported",detail:"b.mp4",resultToken:undefined};
  const missingToken={...base,id:3,resultToken:undefined};
  const replaced={...base,id:4,replaced:true};
  const failed={...base,id:5,status:"failed"};
  assert.equal(canUseRepairResult(unregistered),false);
  assert.equal(canUseRepairResult(missingToken),false);
  assert.equal(canUseRepairResult(replaced),false);
  assert.deepEqual(repairResultSelection([base,unregistered,missingToken,replaced,failed],new Set([1,2,3,4,5])),[{id:1,token:base.resultToken}]);
});

test("repair result counts include unregistered outputs without granting actions",()=>{
  const base={id:1,name:"record.mp4",detail:"validated",status:"success",resultToken:"a".repeat(64),outputPath:"record_repaired.mp4"};
  const items=[base,{...base,id:2,status:"exported",resultToken:undefined},{...base,id:3,status:"failed"},{...base,id:4,status:"skipped"}];
  assert.deepEqual(repairResultCounts(items),{success:1,exported:1,failed:1,skipped:1});
  assert.deepEqual(repairResultSelection(items,new Set([1,2,3,4])),[{id:1,token:base.resultToken}]);
});
test("cleanup and repair task dialogs reuse existing game-specific mask, geometry, and guarded actions",async()=>{
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../ui/repair-dialogs.css",import.meta.url),"utf8");
  const main=await readFile(new URL("../ui/main.tsx",import.meta.url),"utf8");
  const duplicate=await readFile(new URL("../ui/duplicate-panel.tsx",import.meta.url),"utf8");
  const repair=await readFile(new URL("../ui/repair-panel.tsx",import.meta.url),"utf8");
  assert.match(css,/--mm-task-width:720px/);
  assert.match(css,/--mm-task-width:780px/);
  assert.match(css,/padding:24px/);
  assert.match(css,/--mm-mask-rgb[\s\S]*?--mm-mask-opacity,0/);
  assert.match(css,/backdrop-filter:var\(--mm-panel-frost/);
  assert.match(css,/\.mm-task-list\s*\{[^}]*overflow:auto/);
  assert.match(duplicate,/plan.files===0/);
  assert.match(duplicate,/group.extra_keep.map/);
  assert.match(duplicate,/group.remove.map/);
  assert.match(main,/disabled=\{!!busy\|\|duplicatePlan.files===0\}/);
  assert.match(main,/disabled=\{!!busy\|\|!repairResultSelection\(repairReport.items,repairSelection\).length\}/);
  assert.match(repair,/item.outputPath/);
  assert.match(repair,/canUseRepairResult\(item\)/);
});

test("game-switch defaults, independent choices and invalid stored values",async()=>{
  const {parseOptions,cards,papers}=await import("../ui/game-switch-options.ts");
  const {timingDefaults,bannerTimeline,slotTiming,spatialControls,bannerFrames,warpTime,validTiming}=await import("../ui/banner-timeline.ts");
  const initial={enabled:true,paper:"parallax",card:"blinds",timing:{...timingDefaults}};
  for(const raw of [null,"garbage","null",'{"paper":"toString","card":"moved"}'])assert.deepEqual(parseOptions(raw),initial);
  for(const paper in papers)for(const card in cards){
    const expected={enabled:false,paper,card,timing:{...timingDefaults}};assert.deepEqual(parseOptions(JSON.stringify(expected)),expected);
  }
  const parsed=parseOptions('{"timing":{"stretch":99,"step":1,"duration":"bad","tail":-1}}');
  assert.equal(parsed.timing.stretch,.8);assert.equal(parsed.timing.step,45);assert.equal(parsed.timing.duration,540);assert.equal(parsed.timing.tail,0);
  for(const invalid of [null,[],{}, {stretch:.2}, {...timingDefaults,accel:9}, {...timingDefaults,step:"95"}])assert.equal(validTiming(invalid),false);
  assert.equal(validTiming({...timingDefaults}),true);
  const plan=bannerTimeline(6);
  assert.equal(plan.realTotal,1218);
  assert.deepEqual(Array.from({length:6},(_,i)=>Math.round(slotTiming(i,plan).duration)),[583,592,624,671,706,719]);
  assert.deepEqual(Array.from({length:6},(_,i)=>Math.round(slotTiming(i,plan).realStart)),[0,115,208,288,382,499]);
  assert.notDeepEqual(spatialControls(0,plan),spatialControls(2,plan));
  assert.notDeepEqual(spatialControls(2,plan),spatialControls(5,plan));
  const full=bannerTimeline(100);assert.equal(full.slots,24);assert.equal(full.realTotal,2725);
  assert.equal(slotTiming(99,full).slot,23);assert.equal(slotTiming(99,full).realEnd,2725);
  assert.equal(slotTiming(0,bannerTimeline(1)).realStart,0);
  for(const count of [1,6,10,15,24,30,100,1200])for(const cfg of [timingDefaults,{stretch:.8,step:175,duration:950,accel:.65,tail:.7,variation:1.15}]){
    const p=bannerTimeline(count,cfg);let previous=-1;
    for(let i=0;i<=100;i++){const t=warpTime(p.total*i/100,p);assert.ok(t>previous);previous=t}
    for(const style of Object.keys(cards)){
      const frames=bannerFrames(style,"lol",12,p,count-1);
      assert.equal(frames[0].offset,0);assert.equal(frames.at(-1).offset,1);
      assert.equal(frames[0].opacity,0);assert.equal(frames.at(-1).opacity,1);
      assert.ok(frames.every((f,i)=>i===0||f.offset>=frames[i-1].offset&&f.opacity>=frames[i-1].opacity));
    }
  }
});

test("repair progress exposes cancellation during preflight and distinguishes sampled validation",async()=>{
  const {readFile}=await import("node:fs/promises");
  const ui=await readFile(new URL("../ui/repair-panel.tsx",import.meta.url),"utf8");
  const backend=await readFile(new URL("../src/repair_ui.rs",import.meta.url),"utf8");
  const native=await readFile(new URL("../src/clip_covers/native.rs",import.meta.url),"utf8");
  assert.match(ui,/preflight:"正在核对参考录像及输出位置"/);
  assert.match(ui,/onClick=\{cancel\}/);
  assert.match(backend,/publish\(repair::Progress::new\("preflight"\)/);
  assert.match(backend,/ensure!\(!batch,"需手动参考录像/);
  assert.match(backend,/ensure!\(!batch,"需手动选择输出目录/);
  assert.match(native,/clip_ticks\/10,clip_ticks\/2,clip_ticks-clip_ticks\/10-1/);
});
