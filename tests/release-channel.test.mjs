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

import { createHash } from "node:crypto";
import { publishStable } from "../scripts/publish-stable.mjs";

const zip = Buffer.from("portable fixture"), version="0.2.9.28", sha="a".repeat(40);
const name=`MyMoment-${version}-win64-portable.zip`, tag=`v${version}`;
const checksum=Buffer.from(createHash("sha256").update(zip).digest("hex")+"  "+name+"\r\n");
function fake({duplicate=false, badBytes=false, tagTaken=false}={}) {
  const calls=[],assets=[],files=new Map(),base={id:718,draft:true,tag_name:tag,target_commitish:sha};
  return {calls,api:async(m,path,opt={})=>{
    calls.push(m+" "+path);
    if(path.startsWith("/git/ref/tags/")) return tagTaken ? {ref:"already exists"} : null;
    if(path.startsWith("/releases?")) return duplicate ? [base] : [];
    if(m==="POST" && path==="/releases"){assert.equal(opt.json.target_commitish,sha);return base;}
    if(path.startsWith("/releases/718/assets?")){
      const a={id:10+assets.length,name:new URLSearchParams(path.split("?")[1]).get("name"),
        size:opt.upload.length,state:"uploaded"}; assets.push(a);files.set(a.id,opt.upload);return a;
    }
    if(path.startsWith("/releases/assets/"))return badBytes ? Buffer.from("bad") : files.get(+path.split("/").at(-1));
    if(m==="GET" && path==="/releases/718") return {...base, assets};
    if(path==="/git/refs"){assert.deepEqual(opt.json,{ref:"refs/tags/"+tag,sha});return {ref:opt.json.ref, object:{sha}};}
    if(m==="PATCH" && path==="/releases/718"){assert.deepEqual(opt.json,{draft:false,prerelease:false,make_latest:"true"});return {...base,draft:false,prerelease:false,html_url:"verified"};}
    throw Error("unexpected request "+m+" "+path);
  }};
}
test("publish only this run's draft ID with its exact SHA and verified ZIP/checksum asset IDs", async()=>{
  const f=fake();assert.equal(await publishStable(f.api,{version,sha,zip,checksum}),"verified");
  assert.deepEqual(f.calls.slice(-3),["GET /releases/718","POST /git/refs","PATCH /releases/718"]);
});
test("a prior tag or even an unpublished draft is never adopted", async()=>{
  for(const scenario of [{duplicate:true},{tagTaken:true}]){
    const f=fake(scenario);await assert.rejects(publishStable(f.api,{version,sha,zip,checksum}));
    assert.ok(f.calls.every(c=>c.startsWith("GET ")));
  }
});
test("corrupt upload leaves the new draft unpublished and never creates a tag", async()=>{
  const f=fake({badBytes:true});await assert.rejects(publishStable(f.api,{version,sha,zip,checksum}));
  assert.ok(!f.calls.includes("POST /git/refs") && !f.calls.some(c=>c.startsWith("PATCH ")));
});
