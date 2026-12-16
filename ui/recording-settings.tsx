import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Glyph } from "./components";
import { games, type Game, type Recording } from "./model";

function Snapshot({ value }: { value: NonNullable<Recording["snapshot"]> }) {
  const toggle = (on: boolean | null) =>
    on == null ? "未记录" : on ? "开启" : "关闭";
  const fields = [
    ["录制开关", toggle(value.enabled)],
    [
      "画质",
      (value.quality || "未标注") + " · " + value.width + " × " + value.height,
    ],
    ["帧率", value.fps + " FPS"],
    ["事件录制", toggle(value.event)],
    ["整场录制", toggle(value.whole)],
    [
      "存储上限",
      value.limit === false
        ? "未启用"
        : value.cap
          ? value.cap + " GB"
          : "未记录",
    ],
  ];
  return (
    <>
      <div className="metrics accountRecordMetrics">
        {fields.map(([label, text]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{text}</b>
          </div>
        ))}
      </div>
      <div className="recordPath">
        <small>保存目录</small>
        <span title={value.folder}>{value.folder}</span>
      </div>
    </>
  );
}

export function RecordingSettings({
  records,
}: {
  records: Recording[] | null;
}) {
  const [selected, setSelected] = useState<Partial<Record<Game, string>>>({});
  const unassigned = (records || []).filter(
    (item) => item.scope === "unattributed" && item.snapshot,
  );

  return (
    <section>
      <h2>官方录制设置</h2>
      <p>
        按账号显示最近一次可确认的录制日志。日志可能晚于当前设置，只读，不修改游戏配置。
      </p>
      {records === null ? (
        <p>正在核对录制日志…</p>
      ) : (
        (["lol", "val"] as const).map((game) => {
          const accounts = records.filter(
            (r) => r.game === game && r.scope === "account" && r.account,
          );
          const active =
            accounts.find((r) => r.account === selected[game]) || accounts[0];
          return (
            <div key={game} className="recordBlock" data-record-game={game}>
              <div className="settingRow accountRecordHeader">
                <Glyph game={game} />
                <b>{games[game]}</b>
                {active && (
                  <label className="accountRecordPicker">
                    <span>账号</span>
                    <select
                      aria-label={games[game] + "录制设置账号"}
                      value={active.account || ""}
                      onChange={(e) =>
                        setSelected((old) => ({
                          ...old,
                          [game]: e.target.value,
                        }))
                      }
                    >
                      {accounts.map((r, i) => (
                        <option key={r.account} value={r.account || ""}>
                          {r.accountLabel || "账号 " + (i + 1)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <span className="lock">
                  <ShieldCheck aria-hidden="true" />
                  只读
                </span>
              </div>
              {active ? (
                <>
                  <p className="accountRecordSource">
                    {active.reason}
                    {active.snapshot?.when ? " · " + active.snapshot.when : ""}
                  </p>
                  {active.snapshot ? (
                    <Snapshot value={active.snapshot} />
                  ) : (
                    <p>未读取到这个账号的可确认设置。</p>
                  )}
                </>
              ) : (
                <p>还没有识别到这个游戏的本地录像账号。</p>
              )}
            </div>
          );
        })
      )}
      {unassigned.map(({ game, snapshot, reason }) => (
        <details key={game} className="recordBlock unassignedRecord">
          <summary>{games[game]} · 本机录制日志（账号归属未确认）</summary>
          <p>
            {reason}
            {snapshot?.when ? " · " + snapshot.when : ""}
            。不作为任何账号的设置。
          </p>
          {snapshot && <Snapshot value={snapshot} />}
        </details>
      ))}
    </section>
  );
}
