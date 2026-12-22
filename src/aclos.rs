//! Independent reader of the documented local WonderfulDb format. No launcher calls,
//! configuration access, identity caches or persistence of decrypted source documents.
use crate::{file_key, regular, stamp, Report, Source};
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};
fn decode(path: &Path, account: &str) -> Result<V> {
    ensure!(
        regular(path) && path.metadata()?.len() <= 256 * 1024 * 1024,
        "数据文件异常"
    );
    let mut ciphertext = hex::decode(std::fs::read(path)?)?;
    Ok(serde_json::from_slice(decode_cache(
        &mut ciphertext,
        account,
    )?)?)
}
pub(crate) fn decode_cache<'a>(ciphertext: &'a mut [u8], account: &str) -> Result<&'a [u8]> {
    let secret = hex::encode(Sha256::digest(account.as_bytes()));
    let iv = &secret.as_bytes()[..16];
    let decoder =
        cbc::Decryptor::<aes::Aes256>::new_from_slices(&secret.as_bytes()[..32], iv).unwrap();
    let json = decoder
        .decrypt_padded_mut::<Pkcs7>(ciphertext)
        .ok()
        .context("数据格式变化")?;
    Ok(json)
}
fn list(v: &V) -> impl Iterator<Item = &V> {
    v.as_array().into_iter().flatten()
}
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}
fn first<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.is_empty() {
        b
    } else {
        a
    }
}
fn flag(v: &V) -> bool {
    v == 1 || v == "1" || v == true
}
fn valid_timestamp(t: &str) -> bool {
    chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S%.3f").is_ok()
}
/// Treat local event flags as evidence, never as the match scoreboard.
fn timeline(m: &V, v: &V) -> Vec<(i64, String)> {
    let start = s(m, "gameStartTime");
    let end = s(m, "gameEndTime");
    if !valid_timestamp(start) || !valid_timestamp(end) {
        return vec![];
    }
    let kind = s(v, "video_type");
    let death = kind == "死亡集锦";
    let want = if death { "death" } else { "kill" };
    let limit = v["video_duration"].as_i64().unwrap_or_default();
    let mut seen = BTreeSet::new();
    let mut points = vec![];
    for clip in list(&v["rounds"]).flat_map(|r| list(&r["round_clips"])) {
        for e in list(&clip["clip_events"]) {
            let x = &e["event_ext"];
            let t = s(x, "EventTime");
            let agent = s(x, "AgentName");
            if s(e, "event_type") != want
                || s(x, "EventName") != "Shot"
                || !flag(&x[if death { "KilledIsMe" } else { "KillerIsMe" }])
                || agent.is_empty()
                || !agent.eq_ignore_ascii_case(s(&m["agent"], "agent_name"))
                || !valid_timestamp(t)
                || t < start
                || t > end
                || s(x, "KilledPlayerName").is_empty()
                || s(x, "KillerPlayerName").is_empty()
            {
                continue;
            }
            let Some(mut ms) = e["event_sTime"].as_i64() else {
                continue;
            };
            if ms < 0 {
                continue;
            }
            if !matches!(kind, "死亡集锦" | "击杀集锦") {
                let Some(offset) = clip["clip_sTime"].as_i64() else {
                    continue;
                };
                if offset < 0 {
                    continue;
                }
                ms = ms.saturating_add(offset);
            }
            if ms < limit && seen.insert((t, s(x, "KilledPlayerName"))) {
                points.push((ms, want.to_string()))
            }
        }
    }
    points.sort();
    points.dedup();
    points
}
pub(crate) fn display_piece(s: &str) -> Option<&str> {
    let s = s.trim();
    (!s.is_empty() && s.chars().count() <= 80 && !s.chars().any(char::is_control)).then_some(s)
}
pub(crate) fn save_display(db: &Connection, game: &str, account: &str, name: &str, seen: i64, complete: bool) -> Result<()> {
    db.execute("INSERT INTO account_identities VALUES(?1,?2,?3,?4,?5) ON CONFLICT(game,account) DO UPDATE SET display_name=excluded.display_name,seen=excluded.seen,complete=excluded.complete WHERE (excluded.complete,excluded.seen)>=(account_identities.complete,account_identities.seen)", params![game,account,name,seen,complete])?;
    Ok(())
}
fn snapshot_names(rows: &[V]) -> Option<(String, i64, bool)> {
    rows.iter().filter_map(|m| {
        let x=&m["snapshot"];
        let n=display_piece(s(x,"ss_nick")).filter(|x| !x.contains('#'))?;
        let tag=display_piece(s(x,"ss_nick_id").trim_start_matches('#')).filter(|t| !t.contains('#') && t.chars().count() <= 16);
        let raw = m["matches_time"].as_i64().unwrap_or(0);
        let t = match raw { 1_000_000_000..=4_000_000_000 => raw, 1_000_000_000_000..=4_000_000_000_000 => raw/1000, _ => 0 };
        Some((match tag {Some(tag)=>format!("{n}#{tag}"),None=>n.to_owned()},t,tag.is_some()))
    }).max_by_key(|(_,t,complete)|(*complete,*t))
}
// The recording index reports rounds from the recorder's own perspective.
fn round_scores(stats: &V) -> Option<(u64, u64)> {
    let scored = stats["rounds_won"].as_u64()?;
    let conceded = stats["rounds_lost"].as_u64()?;
    let won = stats["has_won"].as_bool()?;
    (scored != conceded && (scored > conceded) == won).then_some((scored, conceded))
}

#[test]
fn scores_follow_the_recorder_without_inference() {
    assert_eq!(round_scores(&json!({"rounds_won": 3, "rounds_lost": 13, "has_won": false})), Some((3,13)));
    assert_eq!(round_scores(&json!({"rounds_won": 13, "rounds_lost": 13, "has_won": false})), None);
    assert_eq!(round_scores(&json!({"rounds_won": 0, "rounds_lost": 13, "has_won": false})), Some((0,13)));
    assert_eq!(round_scores(&json!({"rounds_won": 13, "score": 280})), None);
    assert_eq!(round_scores(&json!({"rounds_won": 9, "rounds_lost": 13, "has_won": true})), None);
    assert_eq!(round_scores(&json!({"rounds_won": 13, "rounds_lost": 9})), None);
    assert_eq!(round_scores(&json!({"rounds_won": -1, "rounds_lost": 13})), None);
    assert_eq!(round_scores(&json!({"rounds_won": 0, "rounds_lost": 0})), None);
}

fn source_token(meta: &std::fs::Metadata, snapshot: bool) -> String {
    let version = if snapshot { "name2:" } else { "scores1:" };
    format!("{version}{}:{}", meta.len(), stamp(meta))
}
fn update(db: &mut Connection, path: &Path, account: &str, snap: bool) -> Result<bool> {
    let meta = path.metadata()?;
    let mark = stamp(&meta);
    let token = source_token(&meta, snap);
    let source = path.to_string_lossy();
    let prev: Option<String> = db
        .query_row(
            "SELECT fingerprint FROM scan_state WHERE source=?1",
            [source.as_ref()],
            |r| r.get(0),
        )
        .optional()?;
    if prev.as_deref() == Some(&token) {
        return Ok(false);
    }
    let data = decode(path, account)?;
    let prefix = if snap {
        "key_snapshot_list"
    } else {
        "key_wonderful_list_"
    };
    let key = format!("{prefix}{account}");
    let empty = Vec::new();
    let rows = if data.as_object().is_some_and(|o| o.is_empty()) {
        ensure!(prev.is_none(), "空对象不能覆盖已解析的索引");
        &empty
    } else {
        data[&key].as_array().context("未知记录结构")?
    };
    let tx = db.transaction()?;
    // This source is changing. Preserve verified prior facts in the same
    // transaction, before either the official rows or award snapshot rotate.
    crate::val_history::capture(&tx)?;
    if snap {
        if let Some((name,time,complete))=snapshot_names(rows) { save_display(&tx,"val",account,&name,if time>0 {time} else {mark/1_000_000_000},complete)?; }
        tx.execute("DELETE FROM snapshots WHERE account=?1", [account])?;
        for m in rows {
            let mid = s(m, "matches_id");
            let a = s(&m["snapshot"], "ss_achieve_type");
            if !mid.is_empty() && matches!(a, "mvp" | "svp") {
                tx.execute(
                    "INSERT OR REPLACE INTO snapshots VALUES (?1,?2,?3)",
                    params![account, mid, a],
                )?;
            }
        }
    } else {
        tx.execute("DELETE FROM events WHERE account=?1", [account])?;
        tx.execute("DELETE FROM official WHERE account=?1", [account])?;
        tx.execute("DELETE FROM matches WHERE account=?1", [account])?;
        for (i, m) in rows.iter().enumerate() {
            let mid = s(m, "matches_id");
            let time = m["matches_time"].as_i64().unwrap_or(0);
            let mk = if mid.is_empty() {
                format!("local-{time}-{i}")
            } else {
                mid.to_string()
            };
            let career = &m["career"];
            let st = &m["stats"];
            let map_id = s(&m["map"], "map_id")
                .rsplit('/')
                .next()
                .unwrap_or_default();
            let mut meta = json!({"time":time,"hero":first(s(career,"hero_name"),s(&m["agent"],"agent_name")),
                "map":first(s(career,"map_name"),map_id),"mode":first(s(career,"game_mode"),s(m,"mode")),
                "won":st["has_won"].as_bool(),"kills":st["kills"].as_i64(),"deaths":st["deaths"].as_i64(),"assists":st["assists"].as_i64(),
                "start":s(m,"gameStartTime"),"end":s(m,"gameEndTime")});
            if let Some((scored, conceded)) = round_scores(st) {
                meta["forScore"] = json!(scored);
                meta["againstScore"] = json!(conceded);
            }
            tx.execute(
                "INSERT INTO matches VALUES (?1,?2,?3)",
                params![account, mk, meta.to_string()],
            )?;
            for v in m["videos"].as_array().context("无视频字段")? {
                let p = PathBuf::from(s(v, "video_src"));
                ensure!(
                    p.is_absolute() && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("mp4")),
                    "未知路径"
                );
                let parent = p.parent().context("路径不完整")?;
                let account_dir = format!("wonderfulVideos{account}");
                let root = parent
                    .ancestors()
                    .take(2)
                    .find(|q| {
                        q.file_name()
                            .is_some_and(|f| f.eq_ignore_ascii_case(&account_dir))
                    })
                    .context("未知账号目录")?;
                ensure!(crate::local_path(root), "不支持网络路径");
                let poster = PathBuf::from(s(v, "video_poster"));
                let cover = if poster.parent() == Some(parent)
                    && poster
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("jpeg"))
                {
                    poster.to_string_lossy().to_string()
                } else {
                    String::new()
                };
                let vk = file_key(&p);
                let extra = json!({"kind":s(v,"video_type"),"fps":v["video_fps"].as_i64(),"level":s(v,"video_level"),"videoId":s(v,"video_id"),"sourceDuration":v["video_duration"].as_i64()});
                tx.execute(
                    "INSERT INTO official VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![
                        vk,
                        account,
                        mk,
                        root.to_string_lossy(),
                        cover,
                        v["video_size"].as_i64(),
                        extra.to_string(),
                        v["video_isProcessing"].as_bool().unwrap_or(false)
                    ],
                )?;
                for (ms, kind) in timeline(m, v) {
                    tx.execute(
                        "INSERT OR IGNORE INTO events VALUES (?1,?2,?3,?4)",
                        params![vk, account, ms, kind],
                    )?;
                }
            }
        }
    }
    ensure!(
        token == source_token(&path.metadata()?, snap),
        "数据正在写入"
    );
    tx.execute(
        "INSERT OR REPLACE INTO scan_state VALUES (?1,?2,?3)",
        params![source, token, rows.len()],
    )?;
    tx.commit()?;
    Ok(true)
}
pub fn refresh(
    db: &mut Connection,
    path: &Path,
    rep: &mut Report,
) -> Result<BTreeMap<String, Source>> {
    if let Ok(dir) = path.read_dir() {
        for file in dir.flatten() {
            let p = file.path();
            let name = file.file_name().to_string_lossy().to_string();
            let account = name.strip_prefix("snapshot").unwrap_or(&name);
            if account.is_empty() || !account.bytes().all(|b| b.is_ascii_digit()) || !regular(&p) {
                continue;
            }
            rep.val_index.checked+=1;
            match update(db, &p, account, name != account) {
              Ok(true)=>rep.val_index.updated+=1,
              Ok(false)=>rep.val_index.unchanged+=1,
              Err(_)=>{ rep.val_index.rejected+=1; rep.val_index.note("索引读取、格式或写入检查未通过");
                rep.warnings.push(format!(
                    "无畏契约账号 …{} 的{}格式异常或正在写入，已保留原索引",
                    &account[account.len().saturating_sub(4)..],
                    if name != account {
                        "快照"
                    } else {
                        "录像库"
                    }
                ));
              }
            }
        }
    } else {
        rep.val_index.unavailable=true;rep.val_index.note("索引目录不可读取");
        rep.warnings
            .push("未发现 ACLOS 录像库，保留本地索引并扫描视频文件".into())
    }
    let mut roots = BTreeMap::new();
    let mut q = db.prepare("SELECT DISTINCT root FROM official WHERE account NOT LIKE 'lol:%'")?;
    for row in q.query_map([], |r| r.get::<_, String>(0))? {
        let p = PathBuf::from(row?);
        roots.insert(file_key(&p), Source::auto("val", p));
    }
    Ok(roots)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn event_offsets_and_bounds() {
        let m = json!({"gameStartTime":"2026-01-01 00:00:00.000","gameEndTime":"2026-01-01 01:00:00.000","agent":{"agent_name":"A"}});
        let e = json!({"event_sTime":4200,"event_type":"kill","event_ext":{"EventName":"Shot","AgentName":"A","KillerIsMe":1,"EventTime":"2026-01-01 00:00:10.000","KilledPlayerName":"a","KillerPlayerName":"b"}});
        let mut v = json!({"video_duration":9000,"video_type":"三杀时刻","rounds":[{"round_clips":[{"clip_sTime":1000,"clip_events":[e,e]}]}]});
        assert_eq!(timeline(&m, &v), vec![(5200, "kill".into())]);
        v["video_type"] = json!("击杀集锦");
        assert_eq!(timeline(&m, &v)[0].0, 4200);
        v["video_duration"] = json!(4000);
        assert!(timeline(&m, &v).is_empty());
    }
}

#[cfg(test)]
#[test]
fn names_never_combine_snapshot_rows() {
    let rows=vec![json!({"matches_time":1_700_000_003,"snapshot":{"ss_nick":"Recent"}}),json!({"matches_time":1_700_000_004,"snapshot":{"ss_nick_id":"999"}}),json!({"matches_time":1_700_000_002_000i64,"snapshot":{"ss_nick":"Complete","ss_nick_id":"#Tag"}})];
    assert_eq!(snapshot_names(&rows),Some(("Complete#Tag".to_owned(),1_700_000_002,true)));
    assert_eq!(snapshot_names(&rows[..2]),Some(("Recent".to_owned(),1_700_000_003,false)));
    assert_eq!(snapshot_names(&rows[1..2]),None);
}

#[cfg(test)]
#[test]
fn snapshot_cache_upgrade_commits_name_and_preserves_award() -> Result<()> {
    use aes::cipher::BlockEncryptMut;

    let dir = tempfile::tempdir()?;
    let account = "10001";
    let path = dir.path().join("snapshot10001");
    let snapshot = json!({"key_snapshot_list10001":[
        {"matches_id":"fixture", "matches_time":1_800_000_000,
         "snapshot":{"ss_nick":"Fixture", "ss_nick_id":"0042", "ss_achieve_type":"mvp"}}
    ]});
    let plain = serde_json::to_vec(&snapshot)?;
    let mut buffer = plain.clone();
    buffer.resize(plain.len() + 16, 0);
    let key = hex::encode(Sha256::digest(account.as_bytes()));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(&key.as_bytes()[..32], &key.as_bytes()[..16]).unwrap();
    let encrypted = enc.encrypt_padded_mut::<Pkcs7>(&mut buffer, plain.len()).unwrap();
    std::fs::write(&path, hex::encode(encrypted))?;
    let mut db = Connection::open_in_memory()?;
    db.execute_batch(include_str!("schema.sql"))?;
    let legacy = source_token(&path.metadata()?, false);
    db.execute("INSERT INTO scan_state VALUES(?1,?2,1)", params![path.to_string_lossy(),legacy])?;
    for _ in 0..2 {
        update(&mut db, &path, account, true)?;
        let who: String = db.query_row("SELECT display_name FROM account_identities WHERE game='val' AND account=?1 AND complete=1", [account], |r| r.get(0))?;
        let award: String = db.query_row("SELECT award FROM snapshots WHERE account=?1 AND mid='fixture'", [account], |r| r.get(0))?;
        assert_eq!(who, "Fixture#0042");
        assert_eq!(award, "mvp");
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn names_stay_separate_from_aliases() -> Result<()> {
    let db = Connection::open_in_memory()?;
    db.execute_batch(include_str!("schema.sql"))?;
    db.execute("INSERT INTO accounts VALUES('val','001','Manual')", [])?;
    save_display(&db, "val", "001", "Recent", 12, false)?;
    save_display(&db, "val", "001", "Complete#0007", 10, true)?;
    save_display(&db, "val", "001", "Uncertain", 14, false)?;
    save_display(&db, "lol", "001", "Other", 15, true)?;
    let r: (String,String) = db.query_row("SELECT a.alias,i.display_name FROM accounts a JOIN account_identities i USING(game,account)", [], |r| Ok((r.get(0)?,r.get(1)?)))?;
    assert_eq!(r,("Manual".into(),"Complete#0007".into()));
    Ok(())
}
