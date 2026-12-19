import { useId, useState } from "react";
import { Button } from "./components";
import type { AppearanceLayout } from "./appearance-model";
import { editScriptFont, effectiveFonts, fontAreas, fontScripts, fontSize, fontSizeRange, preferredCjk, preferredLatin,
  type FontName, type FontScope, type FontScript, type FontSettings, type ScriptFontPatch } from "./typography-model";
import "./typography-settings.css";

const names = { zh: "中文", latin: "英文与数字" } as const;
const sample = "暗黑元首 · Vault 12/8/16 · 4K";
export function TypographySettings({ layout, change }: {
  layout: AppearanceLayout;
  change: (value: FontSettings | undefined) => void;
}) {
  const [scope, chooseScope] = useState<FontScope>("all");
  const uid = useId();
  const settings = layout.fontSettings ?? {};
  const area = scope === "all" ? undefined : settings.areas?.[scope];
  const enabled = scope === "all" || !!area?.enabled;
  const pairs = effectiveFonts(layout, settings, scope);
  const update = (script: FontScript, patch?: ScriptFontPatch) => change(editScriptFont(settings, scope, script, patch));
  const toggle = (checked: boolean) => {
    if (scope === "all") return;
    change({ ...settings, areas: { ...settings.areas, [scope]: { ...area, enabled: checked } } });
  };
  return <fieldset className="mm-typography-settings">
    <legend>字体与字号</legend>
    <label htmlFor={uid + "-area"}>编辑位置</label>
    <select id={uid + "-area"} value={scope} onChange={(e) => chooseScope(e.currentTarget.value as FontScope)}>
      <option value="all">全局默认</option>
      <optgroup label="界面区域">{fontAreas.filter(([key]) => !["hero", "kda", "outcome", "mode", "time", "count", "map"].includes(key))
        .map(([key, text]) => <option key={key} value={key}>{text}</option>)}</optgroup>
      <optgroup label="对局横幅">{fontAreas.filter(([key]) => ["hero", "kda", "outcome", "mode", "time", "count", "map"].includes(key))
        .map(([key, text]) => <option key={key} value={key}>{text}</option>)}</optgroup>
    </select>
    {scope === "all" ? <small>中英文独立设置，两款游戏共用。没有自定义的位置跟随这里。</small>
      : <label className="mm-type-checkbox">
        <input type="checkbox" checked={enabled} onChange={e => toggle(e.currentTarget.checked)} />
        <span>单独调整此位置</span>
      </label>}
    {scope !== "all" && !enabled && <small>当前跟随全局，开启后可单独设置。</small>}
    <div className="mm-type-setting-pair">
      {fontScripts.map(script => {
        const look = pairs[script];
        const options = script === "zh" ? preferredCjk : preferredLatin;
        const id = uid + "-" + script;
        const local = scope === "all" ? settings.all?.[script] : area?.[script];
        return <fieldset key={script} disabled={!enabled} className="mm-type-script-settings">
          <legend>{names[script]}</legend>
          <label htmlFor={id + "-font"}>{names[script]}字体</label>
          <select id={id + "-font"} value={look.font} onChange={e => update(script, { font: e.currentTarget.value as FontName })}>
            {Object.entries(options).map(([name, text]) => <option key={name} value={name}>{text}</option>)}
          </select>
          <label className="mm-type-size" htmlFor={id + "-size"}>
            {names[script]}字号 <output htmlFor={id + "-size"}>{look.size}%</output>
          </label>
          <input type="range" id={id + "-size"} min={fontSizeRange[0]} max={fontSizeRange[1]} value={look.size}
            aria-valuetext={look.size + "%"} onChange={e => update(script, { size: fontSize(e.currentTarget.valueAsNumber) })} />
          <label className="mm-type-checkbox">
            <input type="checkbox" checked={look.bold} onChange={e => update(script, { bold: e.currentTarget.checked })} />
            <span>{names[script]}加粗</span>
          </label>
          {local && <Button type="button" aria-label={"恢复" + names[script] + (scope === "all" ? "原先设置" : "跟随全局")}
            onClick={() => update(script)}>{scope === "all" ? "恢复原先设置" : "跟随全局"}</Button>}
        </fieldset>;
      })}
    </div>
    <div className="mm-type-settings-preview">
      <small>实时预览</small>
      <div data-mm-type-preview={scope} className="mm-type-preview-sample">{sample}</div>
    </div>
    <small>字号可调 60%–200%；未开启加粗时保留原有字重。未安装的字体自动使用备用字体。</small>
  </fieldset>;
}
