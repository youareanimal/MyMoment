import { useState } from "react";
import { Art } from "./components";
import { lolMapIds, lolMapPictureCatalog, type LolMap, type LolMapPictures } from "./lol-map-pictures";

export function LolMapPictureSettings({ pictures, onChange }: {
  pictures: LolMapPictures;
  onChange: (id: LolMap, key: string) => void;
}) {
  return (
    <section>
      <h2>英雄联盟地图图片</h2>
      <p>只改变已识别地图的录像图位，不改变主题背景或地图徽标。选图后单独显示这张地图；沿用默认则保持原来的图层设置。</p>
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

/** Fetch only the current candidate, falling back within the same map. */
export function SelectedLolMapPicture({ sources }: { sources: readonly string[] }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const src = sources.find(candidate => !failed.has(candidate));
  return src ? (
    <div className="matchStripeMapArt" data-selected-lol-map-picture>
      <Art src={src} onError={() => setFailed(old => new Set(old).add(src))} />
    </div>
  ) : null;
}
