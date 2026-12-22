import modes from "./valorant-mode-icons.json" with { type: "json" };

const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const byAlias = new Map(Object.entries(modes).flatMap(([slug, {label, aliases}]) =>
  [slug, label, ...aliases].map(s => [normalize(s), {key: "val-mode-" + slug, label}] as const),
));

/** Never infer a mode from a map, an agent, rank, or a substring. */
export function valModeIcon(mode?: string) {
  return mode ? byAlias.get(normalize(mode)) : undefined;
}
export function isValModeIconKey(key: string) {
  return key.startsWith("val-mode-") && Object.hasOwn(modes, key.slice(9));
}
