import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const hash = b => createHash("sha256").update(b).digest("hex");

// Work only on IDs returned by POST during this run. A failed run may leave a draft;
// do not adopt it (or edit/delete an older release) on a rerun.
export async function publishStable(api, {version, sha, zip, checksum}) {
  assert.match(version, /^\d+(?:\.\d+){3}$/);
  assert.match(sha, /^[0-9a-f]{40}$/);
  const name = `MyMoment-${version}-win64-portable.zip`, tag = `v${version}`;
  const digest = hash(zip);
  assert.equal(checksum.toString("ascii").trimEnd(), `${digest}  ${name}`);
  assert.equal(await api("GET", `/git/ref/tags/${tag}`, {missingOK:true}), null, "tag already exists");
  for (let page=1; ; page++) {
    const releases = await api("GET", `/releases?per_page=100&page=${page}`);
    assert.ok(!releases.some(r => r.tag_name === tag), "release or unpublished draft already exists");
    if (releases.length < 100) break;
  }
  const draft = await api("POST", "/releases", {json:{
    tag_name:tag, target_commitish:sha, draft:true, name:`MyMoment ${tag}`, generate_release_notes:true}});
  const id = draft.id;
  assert.ok(Number.isSafeInteger(id) && id>0);
  const checkDraft = r => {
    assert.equal(r.id,id); assert.equal(r.draft,true); assert.equal(r.tag_name,tag); assert.equal(r.target_commitish,sha);
  };
  checkDraft(draft);
  const uploaded = new Map();
  for (const [assetName, bytes] of [[name,zip],[name+".sha256",checksum]]) {
    const a = await api("POST", `/releases/${id}/assets?name=${encodeURIComponent(assetName)}`, {upload:bytes});
    assert.ok(Number.isSafeInteger(a.id) && a.id>0 && !uploaded.has(a.id));
    assert.equal(a.name,assetName); assert.equal(a.state,"uploaded"); assert.equal(a.size,bytes.length);
    uploaded.set(a.id,assetName);
    const remote = await api("GET", `/releases/assets/${a.id}`, {binary:true});
    assert.equal(hash(remote), hash(bytes), "uploaded bytes differ from the local artifact");
  }
  const ready = await api("GET", `/releases/${id}`);
  checkDraft(ready);
  assert.deepEqual(new Map(ready.assets.map(a => [a.id,a.name])), uploaded, "unexpected assets on draft");
  // Atomically create the immutable expected tag, not a moving branch. A collision fails closed.
  const ref = await api("POST", "/git/refs", {json:{ref:"refs/tags/"+tag,sha}});
  assert.equal(ref.ref,"refs/tags/"+tag); assert.equal(ref.object.sha,sha);
  const published = await api("PATCH", `/releases/${id}`, {json:{draft:false, prerelease:false, make_latest:"true"}});
  assert.equal(published.id,id); assert.equal(published.draft,false); assert.equal(published.prerelease,false);
  return published.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {RELEASE_VERSION:version,GITHUB_SHA:sha,GITHUB_REPOSITORY:repo,GH_TOKEN:token} = process.env;
  assert.match(version ?? "", /^\d+(?:\.\d+){3}$/); assert.match(repo ?? "", /^[\w.-]+\/[\w.-]+$/);
  assert.ok(token, "missing Actions release token");
  const api = async (method, path, {json,upload,binary,missingOK}={}) => {
    const host = upload ? "uploads.github.com" : "api.github.com";
    const resp = await fetch(`https://${host}/repos/${repo}${path}`, {method, headers:{
      "User-Agent":"MyMoment-Release", Authorization:`Bearer ${token}`, "X-GitHub-Api-Version":"2022-11-28",
      Accept:binary ? "application/octet-stream" : "application/vnd.github+json",
      ...(upload || json ? {"Content-Type":upload ? "application/octet-stream" : "application/json"} : {}),
    }, body:upload ?? (json ? JSON.stringify(json) : undefined)});
    if (missingOK && resp.status === 404) return null;
    if (!resp.ok) throw Error(`${method} ${path}: HTTP ${resp.status}`);
    return binary ? Buffer.from(await resp.arrayBuffer()) : resp.json();
  };
  const file=`release/MyMoment-${version}-win64-portable.zip`;
  console.log(await publishStable(api, {version,sha, zip:await readFile(file), checksum:await readFile(file+".sha256")}));
}
