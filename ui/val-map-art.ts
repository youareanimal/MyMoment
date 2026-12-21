import valMapArt from "./valorant-map-online.json" with { type: "json" };

const mapAliasKey = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const verifiedValMapAliases = new Map(
  Object.entries(valMapArt.maps).flatMap(([key, { aliases }]) =>
    [key.slice("val-map-".length), ...aliases].map((alias) => [mapAliasKey(alias), key] as const)),
);

export function verifiedValMapKey(value?: string) {
  return value ? verifiedValMapAliases.get(mapAliasKey(value)) : undefined;
}
