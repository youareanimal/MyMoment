import assert from "node:assert/strict";
import test from "node:test";
import { windowSizeAt } from "../ui/player-window-size.ts";

const viewport={width:1200,height:800}, anchor={x:210, y:120};
test("preview resizes independently without moving its top-left", () => {
  assert.deepEqual(windowSizeAt({width:721.3,height:432.8},anchor,viewport),{width:721,height:433});
  assert.deepEqual(windowSizeAt({width:1,height:2},anchor,viewport),{width:360,height:250});
  assert.deepEqual(windowSizeAt({width:9000,height:9000},anchor,viewport),{width:978,height:668});
});
test("host bounds win over minima, including small and off-centre windows", () => {
  assert.deepEqual(windowSizeAt(viewport,{x:0,y:0},{width:300,height:200}),{width:288,height:188});
  assert.deepEqual(windowSizeAt(viewport,{x:1000,y:700},viewport),{width:188,height:88});
  assert.deepEqual(windowSizeAt(viewport,{x:0,y:0},{width:4,height:5}),{width:1,height:1});
});

test("saved explicit size rejects malformed settings and is not replaced by temporary viewport clamping",async()=>{
 const {readSize,windowSizeAt}=await import("../ui/player-window-size.ts");
 for(const x of ["{}",'{"width":0,"height":500}','{"width":"900","height":500}',"{" ])assert.equal(readSize(x),undefined);
 const want=readSize('{"width":900,"height":515}');
 assert.deepEqual(want,{width:900,height:515});
 assert.ok(windowSizeAt(want,{x:0,y:0},{width:500,height:400}).width<900);
 assert.deepEqual(windowSizeAt(want,{x:0,y:0},{width:1400,height:900}),want);
});

test("classic uses a single full-window background with crisp focus and blurred fill",async()=>{
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../ui/floating-player.css",import.meta.url),"utf8");
  const viewer=await readFile(new URL("../ui/floating-player.tsx",import.meta.url),"utf8");
  const components=await readFile(new URL("../ui/components.tsx",import.meta.url),"utf8");
  assert.match(viewer,/!dossier && art && <>/);
  assert.match(viewer,/className="pv-ambientImage"/);
  assert.match(viewer,/className="pv-focusedImage"/);
  assert.match(css,/pv-focusedImage[\s\S]*?left:calc\(100% - clamp/);
  assert.match(css,/pv-ambientImage[\s\S]*?filter:blur\(26px\)/);
  assert.doesNotMatch(components,/className="pv-classicImage"/);
});
