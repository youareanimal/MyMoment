import { useState } from "react";
import { Art } from "./components";
import { ArtworkInspection, useArtReload } from "./artwork-inspection";
import { lolMapIds, lolMapPictureCatalog, selectedMapPresentation, type LolMap, type LolMapPictures } from "./lol-map-pictures";

export function LolMapPictureSettings({ pictures, onChange }: {
  pictures: LolMapPictures;
  onChange: (id: LolMap, key: string) => void;
}) {
  return (
    <section>
      <h2>英雄联盟地图图片</h2>
      <p>只改变已识别地图的录像图位，不改变主题背景、地图徽标或无畏契约。图片显示仍遵循横幅右键菜单与现有外观设置。未选择图片时沿用当前显示。</p>
      {lolMapIds.map(id => {
        const { label, choices } = lolMapPictureCatalog[id];
        return (
          <label className="settingRow flex-wrap justify-between" key={id}>
            <span>{label}</span>
            <select aria-label={label + "地图图片"} className="w-[16rem] max-w-full"
              value={pictures[id] ?? ""} onChange={event => onChange(id, event.currentTarget.value)}>
              <option value="">沿用当前显示</option>
              {choices.map(({ key, label: name }) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>
        );
      })}
    </section>
  );
}

/** Mounted for an override only. The parent keys this component by the
 * current list of URLs (including artwork epoch and cache-only mode).
 * Failures advance only through pictures of the same identified map. */
export function SelectedLolMapPicture({ sources }: { sources: readonly string[] }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const loader = useArtReload();
  const { preferred, shown, fallback } = selectedMapPresentation(sources, failed, loader.result);
  return <>
    {shown && <div className="matchStripeMapArt" data-selected-lol-map-picture>
      <Art src={shown} onError={() => setFailed(old => new Set(old).add(shown))} />
    </div>}
    <ArtworkInspection label="地图素材" source={preferred} shown={shown} loader={loader}
      fallback={fallback} failed={!shown} className="mmMapInspect"
      selector=".matchStripeMapArt > img" banner />
  </>;
}
