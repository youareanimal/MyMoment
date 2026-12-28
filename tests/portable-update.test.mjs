import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("automatic startup only invokes a check; installation is selected and user-triggered", () => {
  const panel = read("ui/update-panel.tsx");
  assert.match(panel, /autoCheckPref = "mymoment\.portable-auto-check"/);
  assert.match(panel, /if \(!native \|\| !autoCheck\) return;/);
  assert.match(panel, /setTimeout\(\(\) => void check\(true\),/);
  assert.match(panel, /call<\{ message: string \}>\("updateInstall", \[\], info\.latest\)/);
  assert.match(panel, /onClick=\{\(\) => void install\(\)\}/);
  assert.match(read("ui/main.tsx"), /const updates = useUpdates\(setToast\)/);
});

test("preview releases and PR artifacts package the Windows helper", () => {
  const workflow = read(".github/workflows/release.yml");
  assert.match(workflow, /Copy-Item[^\n]+target\/release\/updater\.exe/);
  assert.match(workflow, /prerelease: true/);
  assert.match(workflow, /make_latest: false/);
  assert.match(read(".github/workflows/ci.yml"), /Copy-Item[^\n]+target\/release\/updater\.exe/);
  assert.match(read("Cargo.toml"), /\[\[bin\]\]\s+name = "updater"\s+path = "src\/updater\.rs"/);
});

test("failed update checks clear the previous install offer on both sides of the bridge", () => {
  const panel = read("ui/update-panel.tsx");
  assert.match(panel, /setInfo\(undefined\);\s*try \{\s*const result = await call<UpdateInfo>\("updateCheck"/);
  assert.match(panel, /\} catch \(error\) \{\s*setInfo\(undefined\);\s*setMessage\("检查更新失败：" \+ errorText\(error\)\)/);
  assert.match(panel, /info\?\.available && \(/);
  assert.match(read("src/desktop.rs"), /\*selected = None;\s*let info = upgrade::check\(/);
});


test("update metadata uses one explicit direct agent while zip downloads retain system-proxy routing", () => {
  const upgrade = read("src/upgrade.rs");
  assert.match(upgrade, /fn check_agent\(\) -> ureq::Agent \{[\s\S]*?\.try_proxy_from_env\(false\)[\s\S]*?\.build\(\)/);
  assert.match(upgrade, /fn discover\([^)]*\) -> Result<UpdateInfo> \{\s*let client = check_agent\(\);/);
  assert.match(upgrade, /cloudbase::discover\(cloudbase::INDEX, include_preview\)/);
  assert.match(upgrade, /discover\(LATEST, RELEASES, include_preview\)/);
  assert.match(upgrade, /download_from_sources\(\|url\| agent\(Duration::from_secs\(600\), url\), info, &mirror, zip, progress\)/);
  assert.match(upgrade, /let client = client_for_url\(&url\)\?/);
  assert.match(upgrade, /agent_for_route\(timeout, system_proxy::current_route\(_url\)\?\)/);
});
