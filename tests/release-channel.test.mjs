import assert from "node:assert/strict";
import test from "node:test";
import { isStableMerge } from "../scripts/release-channel.mjs";

const commit = (parents, message) => ["tree "+"0".repeat(40),
  ...Array.from({length:parents}, (_,i) => "parent "+String(i+1).repeat(40)),
  "author Example <test@example.invalid> 0 +0000","",message].join("\n");
const main="refs/heads/main", marker="[release stable]";
test("only an explicit main merge subject opts into the stable channel", () => {
  assert.equal(isStableMerge("push",main,commit(2,marker+"\n\nnotes")),true);
  for(const [event,ref,n,subject] of [
    ["push",main,1,marker],["push",main,0,marker],["push",main,3,marker],
    ["workflow_dispatch",main,2,marker],["push","refs/heads/feature",2,marker],
    ["push",main,2,"Merge PR #1\n\n"+marker],["push",main,2,"prefix "+marker],
    ["push",main,2,marker+" suffix"],["push",main,2,"[release Stable]"],
  ]) assert.equal(isStableMerge(event,ref,commit(n,subject)),false);
});
