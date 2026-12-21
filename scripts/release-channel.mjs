import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function isStableMerge(event, ref, rawCommit) {
  // Read the commit object itself: even a shallow checkout preserves its actual parent headers.
  // Do not interpret an arbitrary PR title, message body, or dispatch input as a release command.
  const split = rawCommit.indexOf("\n\n");
  if (split < 0 || event !== "push" || ref !== "refs/heads/main") return false;
  const parents = rawCommit.slice(0, split).split("\n").filter(s => /^parent [a-f0-9]{40}$/.test(s));
  return parents.length === 2 && rawCommit.slice(split+2).split("\n",1)[0] === "[release stable]";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {GITHUB_SHA:sha,GITHUB_REF:ref,GITHUB_EVENT_NAME:event,GITHUB_OUTPUT:output} = process.env;
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !output) throw Error("Missing Actions context");
  const head = execFileSync("git", ["rev-parse","HEAD"], {encoding:"utf8"}).trim();
  if (head !== sha) throw Error("Release checkout does not match event SHA");
  const raw = execFileSync("git", ["cat-file","commit",sha], {encoding:"utf8"});
  appendFileSync(output, `stable=${isStableMerge(event,ref,raw)}\n`);
}
