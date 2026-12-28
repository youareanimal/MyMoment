import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { plan, sync } from "../scripts/mirror-releases.mjs";
const hash = b => createHash("sha256").update(b).digest("hex");
function fixture(v, preview, extra={}) {
  const tag="v"+v, leaf="MyMoment-"+v+"-win64-portable.zip", zip=Buffer.from("package "+v);
  const sum=Buffer.from(hash(zip)+"  "+leaf+"\r\n");
  const payload = new Map([[leaf,zip],[leaf+".sha256",sum]]);
  return {
    release:{tag_name:tag,prerelease:preview,draft:false,body:"notes",...extra,
      assets:[...payload].map(([name,b])=>({name,state:"uploaded",size:b.length,digest:"sha256:"+hash(b),
        browser_download_url:"https://github.com/youareanimal/MyMoment/releases/download/"+tag+"/"+name}))}, payload
  };
}
test("numeric channel heads first, full public changelog last; never publish draft metadata",async()=>{
  const fs=[fixture("1.2.3.4",false),fixture("1.2.3.53",true),fixture("2.0.0.1",false,{draft:true}),fixture("1.2.3.11",false)];
  const writes=[], payload=new Map(fs.flatMap(f=>[...f.payload]));
  await sync(fs.map(f=>f.release),k=>payload.get(k.leaf),(...a)=>writes.push(a));
  assert.deepEqual(writes.map(w=>w[0]),[
    "v1.2.3.11/MyMoment-1.2.3.11-win64-portable.zip","v1.2.3.11/MyMoment-1.2.3.11-win64-portable.zip.sha256",
    "v1.2.3.53/MyMoment-1.2.3.53-win64-portable.zip","v1.2.3.53/MyMoment-1.2.3.53-win64-portable.zip.sha256","releases.json"]);
  assert.deepEqual(JSON.parse(writes.at(-1)[1]),fs.map(f=>f.release).filter(r=>!r.draft));
  assert.equal(writes.at(-1)[3],true); assert.ok(writes.slice(0,-1).every(w=>!w[3]));
});
test("ambiguous, missing, foreign and unverified inputs are rejected",()=>{
  for(const mutate of [r=>r.assets.pop(),r=>r.assets.push({...r.assets[0]}),r=>r.assets[0].browser_download_url="https://example.com/p",
    r=>r.assets[0].state="new",r=>r.assets[0].size=0,r=>r.assets[0].digest=null]) {
    const {release}=fixture("1.2.3.4",false);mutate(release);assert.throws(()=>plan([release]),/invalid release asset/);
  }
});
test("corrupt bytes, checksum mismatch or a write failure never advance the index",async()=>{
  for(const kind of ["bad-bytes","bad-length","bad-checksum","failed-write"]) {
    const {release,payload}=fixture("1.2.3.4",false), emitted=[];
    if(kind==="bad-checksum"){
      const sum=release.assets[1],data=Buffer.from("0".repeat(64)+"  "+release.assets[0].name+"\r\n");
      sum.digest="sha256:"+hash(data);payload.set(sum.name,data);
    }
    await assert.rejects(sync([release],k=>kind==="bad-bytes"&&!k.key.endsWith(".sha256")?Buffer.alloc(k.size):
      kind==="bad-length"?Buffer.alloc(0):payload.get(k.leaf),key=>{emitted.push(key);if(kind==="failed-write")throw Error("upload failed")}));
    assert.ok(!emitted.includes("releases.json"));
  }
});
