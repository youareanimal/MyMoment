import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

function displayLabel(value: unknown) {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return [...name].length <= 96 && /[\u3400-\u9fff]/u.test(name) && !/[\x00-\x1f\x7f]/u.test(name) ? name : undefined;
}

/** The label need not wait for a decoded poster. Only a verified equipped skin
 * for this recording triggers this read; a late answer cannot label the next clip. */
export function usePlayerSkinLabel(id: number | undefined, known: string | undefined, localOnly: boolean) {
  const recorded = id !== undefined ? displayLabel(known) : undefined;
  const [resolved, setResolved] = useState<{ id: number; name: string }>();
  useEffect(() => {
    let active = true;
    if (id !== undefined && !recorded && "__TAURI_INTERNALS__" in window) {
      invoke<unknown>("preview_skin_label", { skinId: id, localOnly }).then(value => {
        const name = displayLabel(value);
        if (active && name) setResolved({ id, name });
      }).catch(() => { /* Names are optional; the verified hero still displays. */ });
    }
    return () => { active = false; };
  }, [id, recorded, localOnly]);
  return recorded ?? (resolved && resolved.id === id ? resolved.name : undefined);
}
