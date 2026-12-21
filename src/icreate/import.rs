//! Validates the ordinary account document returned by the existing reader.
//! A partial snapshot is not authoritative enough to delete previous rows.
use super::{lol_map, lol_mode, markers, text};
use crate::{file_key, local_path};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use std::{
    collections::{btree_map::Entry, BTreeMap, BTreeSet},
    path::Path,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Stage {
    Fingerprint,
    Read,
    Json,
    Empty,
    NoMatches,
    Changed,
    Database,
}

impl Stage {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Fingerprint => "检查源文件",
            Self::Read => "读取官方文件",
            Self::Json => "解析索引 JSON",
            Self::Empty => "空快照，未覆盖既有记录",
            Self::NoMatches => "验证对局：无可用条目",
            Self::Changed => "源文件在读取时变化",
            Self::Database => "保存本地索引",
        }
    }
}

fn database<T>(result: rusqlite::Result<T>) -> Result<T, Stage> {
    result.map_err(|_| Stage::Database)
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Outcome {
    Unchanged,
    Complete,
    Partial {
        matches: usize,
        skipped_matches: usize,
        skipped_video_lists: usize,
        skipped_videos: usize,
        conflicts: usize,
    },
    KnownPartial(usize),
}

fn partial_source(source: &str) -> String {
    format!("lol-partial:{source}")
}

fn indexed_token(token: &str) -> String {
    // Keep compatibility with already-imported complete snapshots.
    format!("map-mode3:{token}")
}

pub(super) fn checkpoint(
    db: &Connection,
    source: &str,
    token: &str,
) -> Result<Option<Outcome>, Stage> {
    let token = indexed_token(token);
    let partial: Option<(String, usize)> = database(
        db.query_row(
            "SELECT fingerprint,count FROM scan_state WHERE source=?1",
            [partial_source(source)],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional(),
    )?;
    if let Some((previous, count)) = partial {
        // A different revision (even a return to the last complete one) must
        // be imported again to reconcile rows committed by the partial one.
        return Ok((previous == token).then_some(Outcome::KnownPartial(count)));
    }
    let complete = database(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM scan_state WHERE source=?1 AND fingerprint=?2)",
        params![source, token],
        |r| r.get::<_, bool>(0),
    ))?;
    Ok(complete.then_some(Outcome::Unchanged))
}

const KDA: [&str; 3] = ["kills", "deaths", "assists"];

fn stat(value: &Value) -> Option<i64> {
    value.as_i64().filter(|n| *n >= 0)
}

pub(crate) fn verified_kda(meta: &Value) -> Option<[i64; 3]> {
    Some([
        stat(&meta["kills"])?,
        stat(&meta["deaths"])?,
        stat(&meta["assists"])?,
    ])
}

fn match_entry(item: &Value) -> Option<(&str, Value)> {
    let g = &item["gameInfo"];
    let mid = text(g, "matches_id");
    let st = &g["stats"];
    if mid.len() != 12 || !mid.bytes().all(|b| b.is_ascii_digit()) || !st.is_object() {
        return None;
    }
    // battle_result=1 also occurs without a winning team. Never mark it as a loss.
    let win = match (st["battle_result"].as_i64(), st["has_won"].as_bool()) {
        (Some(2), Some(true)) => Some(true),
        (Some(3), Some(false)) => Some(false),
        _ => None,
    };
    let time = g["matches_time"]
        .as_i64()
        .filter(|t| (1_000_000_000..4_000_000_000).contains(t))
        .map(|t| t * 1000);
    let mode = lol_mode(g["queue_id"].as_i64(), text(st, "mode_name"));
    let map = lol_map(text(g, "map_name"), mode);
    Some((
        mid,
        json!({
            "hero": text(st, "heroName"), "heroEn": text(st, "heroEnName"),
            "mode": mode, "map": map, "won": win, "time": time,
            "kills": stat(&st["kills"]), "deaths": stat(&st["deaths"]), "assists": stat(&st["assists"]),
        }),
    ))
}

fn present(value: &Value) -> bool {
    !value.is_null() && value.as_str() != Some("")
}

/// The same explicit game can occur more than once with different clips.
/// Missing fields can be combined; two contradictory facts cannot.
fn combine(previous: &mut Value, incoming: Value) -> bool {
    let fields = incoming.as_object().expect("validated match object");
    if fields
        .iter()
        .any(|(k, v)| present(v) && present(&previous[k]) && v != &previous[k])
    {
        return false;
    }
    for (k, v) in fields {
        if present(v) && !present(&previous[k]) {
            previous[k] = v.clone();
        }
    }
    true
}

#[derive(PartialEq)]
struct VideoEntry {
    mid: String,
    root: String,
    poster: String,
    size: i64,
    extra: Value,
    events: BTreeSet<(i64, &'static str)>,
}

fn video_entry(account: &str, mid: &str, game: &Value, v: &Value) -> Option<(String, VideoEntry)> {
    let path = Path::new(text(v, "videoSrc"));
    let parent = path.parent()?;
    let root = parent.parent()?;
    if !local_path(path)
        || !root
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case(account))
        || !parent
            .file_name()
            .is_some_and(|s| s == mid || s.eq_ignore_ascii_case("record"))
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("mp4"))
    {
        return None;
    }
    let size = v["videoSize"].as_i64().filter(|size| *size > 0)?;
    let poster = Path::new(text(v, "videoPoster"));
    let poster = if poster.parent() == Some(parent)
        && poster
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("jpeg"))
    {
        poster.to_string_lossy().into_owned()
    } else {
        String::new()
    };
    Some((
        file_key(path),
        VideoEntry {
            mid: mid.into(),
            root: root.to_string_lossy().into_owned(),
            poster,
            size,
            extra: json!({
                "kind": text(v, "highLightName"),
                "fps": v["fps"].as_i64(),
                "sourceDuration": v["duration"].as_i64(),
            }),
            events: markers(game, v),
        },
    ))
}

#[derive(Default)]
struct Batch {
    empty: bool,
    matches: BTreeMap<String, Value>,
    videos: BTreeMap<String, VideoEntry>,
    skipped_matches: usize,
    skipped_video_lists: usize,
    skipped_videos: usize,
    conflicts: usize,
}

impl Batch {
    fn parse(account: &str, rows: Vec<Value>) -> Self {
        let mut batch = Self {
            empty: rows.is_empty(),
            ..Self::default()
        };
        let mut ambiguous_matches = BTreeSet::new();
        let mut ambiguous_keys = BTreeSet::new();
        for row in rows {
            let Some((mid, meta)) = match_entry(&row) else {
                batch.skipped_matches += 1;
                continue;
            };
            if ambiguous_matches.contains(mid) {
                continue;
            }
            match batch.matches.entry(mid.into()) {
                Entry::Vacant(entry) => {
                    entry.insert(meta);
                }
                Entry::Occupied(mut entry) => {
                    if !combine(entry.get_mut(), meta) {
                        entry.remove();
                        ambiguous_matches.insert(mid.to_owned());
                        batch.skipped_matches += 1;
                        continue;
                    }
                }
            }
            let Some(videos) = row["videos"].as_array() else {
                // A validated game counts even if none of its clip list is usable.
                batch.skipped_video_lists += 1;
                continue;
            };
            for v in videos {
                let Some((key, video)) = video_entry(account, mid, &row["gameInfo"], v) else {
                    batch.skipped_videos += 1;
                    continue;
                };
                if ambiguous_keys.contains(&key) {
                    continue;
                }
                match batch.videos.entry(key) {
                    Entry::Vacant(entry) => {
                        entry.insert(video);
                    }
                    Entry::Occupied(entry) if entry.get() != &video => {
                        let (key, _) = entry.remove_entry();
                        ambiguous_keys.insert(key);
                        batch.conflicts += 1;
                    }
                    Entry::Occupied(_) => {} // Identical metadata is idempotent.
                }
            }
        }
        batch
            .videos
            .retain(|_, video| batch.matches.contains_key(&video.mid));
        batch
    }

    fn partial(&self) -> bool {
        self.skipped_matches != 0
            || self.skipped_video_lists != 0
            || self.skipped_videos != 0
            || self.conflicts != 0
    }

    fn avoid_reassignments(&mut self, tx: &Transaction<'_>, account: &str) -> Result<(), Stage> {
        let mut owner = database(tx.prepare("SELECT account,mid FROM official WHERE key=?1"))?;
        let mut conflicts = Vec::new();
        for (key, video) in &self.videos {
            let old: Option<(String, String)> = database(
                owner
                    .query_row([key], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional(),
            )?;
            if old.is_some_and(|(id, mid)| id != account || mid != video.mid) {
                conflicts.push(key.clone());
            }
        }
        self.conflicts += conflicts.len();
        for key in conflicts {
            self.videos.remove(&key);
        }
        Ok(())
    }

    fn keep_confirmed_kda(&mut self, tx: &Transaction<'_>, account: &str) -> Result<(), Stage> {
        let mut read =
            database(tx.prepare("SELECT meta FROM matches WHERE account=?1 AND mid=?2"))?;
        for (mid, meta) in &mut self.matches {
            if verified_kda(meta).is_some() {
                continue;
            }
            let old: Option<String> = database(
                read.query_row(params![account, mid], |r| r.get(0))
                    .optional(),
            )?;
            let Some(kda) = old
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|meta| verified_kda(&meta))
            else {
                continue;
            };
            // Don't mix in values from an older result if the new file
            // contains a contradictory stat for this exact same match.
            if KDA
                .iter()
                .zip(kda)
                .all(|(&k, n)| stat(&meta[k]).is_none_or(|v| v == n))
            {
                for (k, n) in KDA.into_iter().zip(kda) {
                    meta[k] = json!(n);
                }
            }
        }
        Ok(())
    }

    fn save(&self, tx: &Transaction<'_>, account: &str) -> Result<(), Stage> {
        for (mid, meta) in &self.matches {
            database(tx.execute(
                "INSERT INTO matches(account,mid,meta) VALUES(?1,?2,?3)
                 ON CONFLICT(account,mid) DO UPDATE SET meta=excluded.meta",
                params![account, mid, meta.to_string()],
            ))?;
        }
        for (key, v) in &self.videos {
            let written = database(tx.execute(
                "INSERT INTO official(key,account,mid,root,poster,size,extra,processing)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,0)
                 ON CONFLICT(key) DO UPDATE SET root=excluded.root,poster=excluded.poster,
                    size=excluded.size,extra=excluded.extra,processing=excluded.processing
                 WHERE official.account=excluded.account AND official.mid=excluded.mid",
                params![
                    key,
                    account,
                    v.mid,
                    v.root,
                    v.poster,
                    v.size,
                    v.extra.to_string()
                ],
            ))?;
            if written != 1 {
                return Err(Stage::Database);
            }
            database(tx.execute(
                "DELETE FROM events WHERE key=?1 AND account=?2",
                params![key, account],
            ))?;
            for (ms, kind) in &v.events {
                database(tx.execute(
                    "INSERT INTO events(key,account,ms,kind) VALUES(?1,?2,?3,?4)",
                    params![key, account, ms, kind],
                ))?;
            }
        }
        Ok(())
    }
}

pub(super) fn apply(
    db: &mut Connection,
    source: &str,
    account: &str,
    token: &str,
    bytes: Vec<u8>,
    still_current: impl FnOnce() -> bool,
) -> Result<Outcome, Stage> {
    let rows = serde_json::from_slice(&bytes).map_err(|_| Stage::Json)?;
    drop(bytes);
    let mut batch = Batch::parse(account, rows);
    if batch.matches.is_empty() && !batch.empty {
        return Err(Stage::NoMatches);
    }
    let id = format!("lol:{account}");
    let tx = database(db.transaction())?;
    if batch.empty
        && database(tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM matches WHERE account=?1
              UNION ALL SELECT 1 FROM official WHERE account=?1
              UNION ALL SELECT 1 FROM events WHERE account=?1)",
            [&id],
            |r| r.get::<_, bool>(0),
        ))?
    {
        return Err(Stage::Empty);
    }
    batch.avoid_reassignments(&tx, &id)?;
    batch.keep_confirmed_kda(&tx, &id)?;
    let partial = batch.partial();
    if !partial {
        for table in ["official", "matches", "events"] {
            database(tx.execute(&format!("DELETE FROM {table} WHERE account=?1"), [&id]))?;
        }
        // The existing historical pass can reapply verified mode/map facts.
        database(tx.execute(
            "DELETE FROM scan_state WHERE source LIKE ?1",
            [format!("lol-display:{account}/%")],
        ))?;
        database(tx.execute(
            "DELETE FROM scan_state WHERE source=?1",
            [partial_source(source)],
        ))?;
    } else {
        for mid in batch.matches.keys() {
            database(tx.execute(
                "DELETE FROM scan_state WHERE source=?1",
                [format!("lol-display:{account}/{mid}")],
            ))?;
        }
    }
    batch.save(&tx, &id)?;
    database(tx.execute(
        "INSERT INTO scan_state(source,fingerprint,count) VALUES(?1,?2,?3)
         ON CONFLICT(source) DO UPDATE SET fingerprint=excluded.fingerprint,count=excluded.count",
        params![
            if partial {
                partial_source(source)
            } else {
                source.to_owned()
            },
            indexed_token(token),
            batch.matches.len()
        ],
    ))?;
    if !still_current() {
        return Err(Stage::Changed);
    }
    database(tx.commit())?;
    Ok(if partial {
        Outcome::Partial {
            matches: batch.matches.len(),
            skipped_matches: batch.skipped_matches,
            skipped_video_lists: batch.skipped_video_lists,
            skipped_videos: batch.skipped_videos,
            conflicts: batch.conflicts,
        }
    } else {
        Outcome::Complete
    })
}

#[cfg(test)]
mod tests;
