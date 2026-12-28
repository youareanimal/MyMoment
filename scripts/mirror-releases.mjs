// Release transport only: no build, release publication, admin key or CLI plugin.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const repo = "youareanimal/MyMoment";
const page = "https://github.com/" + repo + "/releases";
const origin = "https://mcp-d8g7q8ars1c8af365.api.tcloudbasegateway.com";
const objects = origin + "/v1/storages/object/";
const bucket = "mymoment-updates/";
const maxIndex = 8 << 20, maxZip = 100 << 20;
const sha = data => createHash("sha256").update(data).digest("hex");
const check = (ok, message) => { if (!ok) throw Error(message); };
const request = (url, opts = {}) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000), ...opts });

async function bytes(r, limit) {
  check(r.status === 200, "Download failed: HTTP " + r.status);
  const chunks = []; let length = 0;
  for await (const chunk of r.body) {
    length += chunk.length; check(length <= limit, "Download exceeded size limit"); chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function plan(rows) {
  // Official portable releases are four numeric components, not lexical order.
  const sorted = rows.filter(r => r.draft === false && /^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){3}$/.test(r.tag_name))
    .sort((a,b) => {
      const x = a.tag_name.slice(1).split(".").map(Number), y = b.tag_name.slice(1).split(".").map(Number);
      for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return y[i] - x[i];
      return 0;
    });
  const stable = sorted.find(r => r.prerelease === false);
  check(stable && sorted.length, "No stable portable release");
  // Mirror the current stable and latest preview; include full public metadata
  // (including intermediate changelogs) even if some older ZIPs are GitHub-only.
  const targets = [stable, sorted.find(r => r.prerelease === true)].filter(Boolean);
  const files = targets.map(r => {
    const name = "MyMoment-" + r.tag_name.slice(1) + "-win64-portable.zip";
    return [name, name + ".sha256"].map((leaf, i) => {
      const a = r.assets.filter(a => a.name === leaf && a.state === "uploaded");
      const url = page + "/download/" + r.tag_name + "/" + leaf;
      check(a.length === 1 && a[0].browser_download_url === url && /^sha256:[\da-f]{64}$/.test(a[0].digest) &&
        Number.isSafeInteger(a[0].size) && a[0].size > 0 && a[0].size <= (i ? 1024 : maxZip), "Missing / invalid release asset: " + leaf);
      return { key: r.tag_name + "/" + leaf, leaf, url, size: a[0].size, hash: a[0].digest.slice(7) };
    });
  });
  return { rows: rows.filter(r => r.draft === false), files };
}

async function releaseBytes(file) {
  let url = file.url;
  for (let i=0; i<4; i++) {
    const r = await request(url, { redirect:"manual" });
    if ([301,302,303,307,308].includes(r.status)) {
      const u = new URL(r.headers.get("location") || "", url);
      await r.body?.cancel();
      check(u.protocol === "https:" && !u.port && !u.username && !u.password &&
        ["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"].includes(u.hostname),
        "Untrusted release redirect");
      url = u.href; continue;
    }
    const data = await bytes(r, file.size);
    return data;
  }
  throw Error("Too many release redirects");
}

async function publish(key, data, type, token, mutable = false) {
  const headers = { Authorization: "Bearer " + token, "Content-Type": type,
    "Cache-Control": mutable ? "no-cache, max-age=0, must-revalidate" : "public, max-age=31536000, immutable" };
  if (mutable) headers["x-upsert"] = "true";
  const url = objects + "public/" + bucket + key;
  // Existing version paths must never be overwritten. Rerunning is safe only
  // if a readback has exactly the same bytes, including interrupted runs.
  let upload = true;
  if (!mutable) {
    const previous = await request(url + "?verify=" + Date.now());
    if (previous.status === 200) {
      check((await bytes(previous, data.length)).equals(data), "Immutable object differs: " + key);
      upload = false;
    } else {
      // Nonexistent keys may be reported as 400 or 404 by Storage. POST is
      // create-only regardless; reject other errors instead of trusting them.
      check([400, 404].includes(previous.status), "Cannot check object: HTTP " + previous.status); await previous.body?.cancel();
    }
  }
  if (upload) {
    const r = await request(objects + bucket + key, {method:"POST", headers, body:data});
    check(r.ok, "CloudBase upload failed for " + key + ": HTTP " + r.status);
    const body = await r.json(); check(body.Id && body.Key, "Unconfirmed upload: " + key);
    check((await bytes(await request(url + "?verify=" + Date.now()), data.length)).equals(data), "Readback differs: " + key);
  }
}

export async function sync(rows, read, write) {
  const { rows: visible, files } = plan(rows);
  const index = Buffer.from(JSON.stringify(visible));
  check(index.length <= maxIndex, "Manifest exceeds desktop parser limit");
  for (const [zip, sum] of files) {
    const [data, checksum] = await Promise.all([read(zip), read(sum)]);
    for (const [file, content] of [[zip,data],[sum,checksum]])
      check(content.length === file.size && sha(content) === file.hash, "GitHub release bytes differ: " + file.leaf);
    check(checksum.toString("ascii").trim() === zip.hash + "  " + zip.leaf, "Checksum file differs: " + zip.leaf);
    await write(zip.key, data, "application/zip");
    await write(sum.key, checksum, "text/plain");
  }
  await write("releases.json", index, "application/json", true);
}

async function run() {
  const { CLOUDBASE_RELEASE_USER: username, CLOUDBASE_RELEASE_PASSWORD: password } = process.env;
  check(username && password, "CloudBase mirror NOT updated: configure the cloudbase-updates environment secrets.");
  const auth = await request(origin + "/auth/v1/signin", {method:"POST",
    headers:{"Content-Type":"application/json","x-device-id":"mymoment-github-release"},
    body:JSON.stringify({username,password})});
  check(auth.ok, "CloudBase publisher sign-in failed: HTTP " + auth.status);
  const {access_token: token} = await auth.json(); check(typeof token === "string" && token.length, "Missing publisher token");
  const rows = [];
  const headers = { Accept:"application/vnd.github+json", "X-GitHub-Api-Version":"2022-11-28", "User-Agent":"MyMoment-Release-Mirror" };
  if (process.env.GH_TOKEN) headers.Authorization = "Bearer " + process.env.GH_TOKEN;
  for (let n=1; ; n++) {
    check(n <= 50, "Release history exceeds safety cap");
    const r = await request("https://api.github.com/repos/" + repo + "/releases?per_page=100&page=" + n,
      {headers});
    const batch = JSON.parse(await bytes(r, maxIndex)); check(Array.isArray(batch), "Invalid release list");
    rows.push(...batch); if (batch.length < 100) break;
  }
  await sync(rows, releaseBytes, (key,data,type,mutable) => publish(key,data,type,token,mutable));
  console.log("CloudBase: verified stable/preview ZIPs, checksums and public releases.json.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run().catch(e => { console.error(e.message); process.exitCode = 1; });
