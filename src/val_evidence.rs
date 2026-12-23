//! Account-scoped read model for VALORANT. Never writes client tables or media.
use crate::{
    val_history,
    val_job_logs::{self, Job},
    *,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

pub(crate) fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        && s.bytes().any(|b| b.is_ascii_hexdigit() && b != b'0')
}
#[derive(Debug, PartialEq)]
pub(crate) enum Native {
    Record,
    Group(String),
}
fn lexical(p: &Path) -> bool {
    if !p.is_absolute()
        || p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(p.components().next(),Some(Component::Prefix(x)) if matches!(x.kind(),Prefix::Disk(_)))
            || p.components()
                .skip(1)
                .any(|c| c.as_os_str().to_string_lossy().contains(':'))
        {
            return false;
        }
    }
    true
}
pub(crate) fn native_kind(p: &Path, root: &Path, account: &str) -> Option<Native> {
    if account.is_empty()
        || account.len() > 64
        || !account.bytes().all(|b| b.is_ascii_digit())
        || !lexical(p)
        || !lexical(root)
    {
        return None;
    }
    let raw = p.to_str()?;
    if raw.split(['/', '\\']).any(|c| {
        matches!(c, "." | "..") || c.ends_with(['.', ' ']) || c.chars().any(char::is_control)
    }) {
        return None;
    }
    if !root
        .file_name()?
        .to_str()?
        .eq_ignore_ascii_case(&format!("wonderfulVideos{account}"))
        || !p.extension()?.eq_ignore_ascii_case("mp4")
    {
        return None;
    }
    let parent = p.parent()?;
    if file_key(parent.parent()?) != file_key(root) {
        return None;
    }
    let dir = parent.file_name()?.to_str()?;
    let name = p.file_stem()?.to_str()?;
    // The scanner may itself discover a root under a Windows short name (or
    // a literal tilde). Its spelling was checked above, never expanded or
    // guessed. Do not allow a short filename to masquerade as a native clip.
    if name.contains('~') {
        return None;
    }
    let date = |s: &str| {
        s.len() == 15 && chrono::NaiveDateTime::parse_from_str(s, "%Y%m%d-%H%M%S").is_ok()
    };
    if dir.eq_ignore_ascii_case("record") && date(name) {
        return Some(Native::Record);
    }
    let hash = name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit());
    let dated = name.get(..15).is_some_and(date)
        && (name.len() == 15 || name.as_bytes().get(15) == Some(&b'-'))
        && !name.to_ascii_lowercase().contains("-template-");
    (is_uuid(dir) && (hash || dated)).then(|| Native::Group(dir.to_ascii_lowercase()))
}

const FIELDS: &[&[&str]] = &[
    &["hero"],
    &["map"],
    &["mode"],
    &["kills", "deaths", "assists"],
    &["won", "forScore", "againstScore"],
    &["award"],
];
pub(crate) fn missing(v: &Value) -> bool {
    v.is_null()
        || v.as_str().is_some_and(|s| {
            matches!(
                s.trim().to_ascii_lowercase().as_str(),
                "" | "unknown"
                    | "none"
                    | "null"
                    | "n/a"
                    | "—"
                    | "-"
                    | "未识别"
                    | "未知"
                    | "未记录"
                    | "abilitydraftagent"
            )
        })
}
fn extract(v: &Value, names: &[&str]) -> Option<Value> {
    let mut out = json!({});
    for &k in names {
        let x = &v[k];
        let ok = match k {
            "hero" | "map" | "mode" => x.as_str().is_some_and(|s| {
                !missing(x) && s.chars().count() <= 96 && !s.chars().any(char::is_control)
            }),
            "award" => matches!(x.as_str(), Some("mvp" | "svp")),
            "won" => x.is_boolean(),
            _ => x.as_i64().is_some_and(|n| (0..=10000).contains(&n)),
        };
        if !ok {
            return None;
        }
        out[k] = x.clone();
    }
    if names.contains(&"won") {
        let a = out["forScore"].as_i64()?;
        let b = out["againstScore"].as_i64()?;
        if a == b || out["won"].as_bool()? != (a > b) {
            return None;
        }
    }
    Some(out)
}
fn consensus(rows: &[&Value], names: &[&str]) -> (Option<Value>, bool) {
    let mut one = None;
    for data in rows.iter().filter_map(|v| extract(v, names)) {
        if one.as_ref().is_some_and(|before: &Value| {
            names
                .iter()
                .any(|k| !crate::val_labels::equivalent(k, &before[*k], &data[*k]))
        }) {
            return (None, true);
        }
        one = Some(data);
    }
    (one, false)
}
type Group = (String, String);
pub(crate) struct Row {
    pub id: i64,
    pub key: String,
    pub root: String,
    pub account: String,
    pub mid: String,
    pub size: i64,
    pub stamp: i64,
    pub fid: String,
    pub kind: Native,
}
#[derive(Clone)]
pub(crate) struct Ref {
    pub account: String,
    pub mid: String,
    pub root: String,
    pub size: Option<i64>,
    pub busy: bool,
}
type Facts = HashMap<Group, Vec<Value>>;
fn indexed(db: &Connection) -> Result<(HashMap<String, Ref>, Facts)> {
    let mut refs = HashMap::new();
    let mut stmt = db.prepare("SELECT coalesce(key,''),coalesce(account,''),coalesce(mid,''),coalesce(root,''),size,processing FROM official")?;
    let mut q = stmt.query([])?;
    while let Some(r) = q.next()? {
        refs.insert(
            r.get(0)?,
            Ref {
                account: r.get(1)?,
                mid: r.get::<_, String>(2)?.to_ascii_lowercase(),
                root: file_key(Path::new(&r.get::<_, String>(3)?)),
                size: r.get(4)?,
                busy: r.get::<_, Option<i64>>(5)? != Some(0),
            },
        );
    }
    let mut all = Facts::new();
    for (sql, aw) in [
        (
            "SELECT account,mid,meta FROM matches WHERE account NOT LIKE 'lol:%' AND typeof(mid)='text' AND typeof(meta)='text'",
            false,
        ),
        ("SELECT account,mid,award FROM snapshots WHERE typeof(account)='text' AND typeof(mid)='text' AND award IN ('mvp','svp')", true),
    ] {
        let mut stmt = db.prepare(sql)?;
        let mut q = stmt.query([])?;
        while let Some(r) = q.next()? {
            let mid = r.get::<_, String>(1)?;
            if !is_uuid(&mid) {
                continue;
            }
            let x = r.get::<_, String>(2)?;
            let Some(meta) = (if aw {
                Some(json!({"award":x}))
            } else {
                serde_json::from_str(&x).ok()
            }) else {
                continue;
            };
            all.entry((r.get(0)?, mid.to_ascii_lowercase()))
                .or_default()
                .push(meta);
        }
    }
    Ok((refs, all))
}
fn live(db: &Connection) -> Result<Vec<Row>> {
    let mut stmt=db.prepare("SELECT v.id,v.key,v.path,v.source,v.account,v.mid,v.size,v.stamp,v.identity,v.duration,v.width,v.height FROM videos v JOIN sources s ON s.path=v.source WHERE v.game='val' AND s.game='val' AND NOT s.manual AND v.online AND NOT v.hidden AND (coalesce(v.issue,'')='' OR v.issue IN ('无法识别名字','对局信息不完整'))")?;
    let mut q = stmt.query([])?;
    let mut rows = vec![];
    while let Some(r) = q.next()? {
        let p = PathBuf::from(r.get::<_, String>(2)?);
        let root = PathBuf::from(r.get::<_, String>(3)?);
        let account: String = r.get(4)?;
        let Some(kind) = native_kind(&p, &root, &account) else {
            continue;
        };
        let key: String = r.get(1)?;
        let mid = r.get::<_, String>(5)?.to_ascii_lowercase();
        if file_key(&p) != key
            || match &kind {
                Native::Group(id) => mid != *id,
                Native::Record => !mid.is_empty(),
            }
        {
            continue;
        }
        let fid: String = r.get(8)?;
        let size: i64 = r.get(6)?;
        let stamp_db: i64 = r.get(7)?;
        if size <= 0
            || stamp_db <= 0
            || fid.is_empty()
            || (9..=11).any(|i| r.get::<_, i64>(i).unwrap_or(0) <= 0)
            || !p.parent().is_some_and(safe_directory)
            || !regular(&p)
            || !p
                .metadata()
                .is_ok_and(|m| m.len() == size as u64 && stamp(&m) == stamp_db)
            || identity(&p).ok().as_ref() != Some(&fid)
        {
            continue;
        }
        rows.push(Row {
            id: r.get(0)?,
            key,
            root: file_key(&root),
            account,
            mid,
            size,
            stamp: stamp_db,
            fid,
            kind,
        });
    }
    Ok(rows)
}

pub(crate) fn refresh(db: &Connection, env: &Environment) -> Result<()> {
    let rows = live(db)?;
    let allowed = rows.iter().map(|r| r.root.clone()).collect();
    let batch = val_job_logs::read(env, &allowed);
    let empty = HashSet::new();
    project(
        db,
        &rows,
        batch.as_ref().map(|b| b.0.as_slice()),
        batch.as_ref().map_or(&empty, |b| &b.1),
    )
}
fn project(
    db: &Connection,
    rows: &[Row],
    batch: Option<&[Job]>,
    blocked: &HashSet<String>,
) -> Result<()> {
    let (refs, current) = indexed(db)?;
    let hist = val_history::read(db)?;
    // A rotated, verified direct mapping for the same file identity remains
    // stronger than a new contradictory generation job. It is NOT a current
    // official link and never changes the official-link counter.
    let mut bindings = refs.clone();
    for r in rows {
        if let Some(h) = hist.get(&r.key).filter(|h| h.account == r.account) {
            bindings.entry(r.key.clone()).or_insert_with(|| Ref {
                account: r.account.clone(),
                mid: h.mid.to_ascii_lowercase(),
                root: r.root.clone(),
                size: Some(r.size),
                busy: false,
            });
        }
    }
    let (archive, veto, blocked_meta) =
        crate::val_log_history::reconcile(db, rows, batch, &bindings, blocked, &current)?;
    let mut usable_jobs = batch.unwrap_or_default().to_vec();
    for j in &mut usable_jobs {
        if let (Some(mask), Some(meta)) = (blocked_meta.get(&j.record_key), j.meta.as_object_mut())
        {
            meta.retain(|field, _| !mask.contains(field));
        }
    }
    let jobs = usable_jobs.as_slice();
    let by_key: HashMap<_, _> = rows.iter().map(|r| (r.key.as_str(), r)).collect();
    let mut record_ids: HashMap<&str, BTreeSet<&str>> = HashMap::new();
    for j in jobs {
        record_ids.entry(&j.record_key).or_default().insert(&j.mid);
    }
    let mut direct = HashMap::new();
    let mut logs: HashMap<(&str, &str, &str), Vec<&Value>> = HashMap::new();
    for j in jobs {
        if veto.contains(&j.record_key)
            || blocked.contains(&j.record_key)
            || record_ids[j.record_key.as_str()].len() != 1
        {
            continue;
        }
        let actual = by_key.get(j.record_key.as_str());
        if let Some(o) = bindings.get(&j.record_key) {
            if o.account != j.account
                || o.mid != j.mid
                || o.root != j.root_key
                || o.busy
                || !actual.is_some_and(|r| o.size == Some(r.size))
            {
                continue;
            }
        }
        if actual.is_some_and(|r| {
            r.account != j.account || r.root != j.root_key || r.kind != Native::Record
        }) {
            continue;
        }
        direct.insert(j.record_key.as_str(), j.mid.as_str());
        logs.entry((&j.account, &j.root_key, &j.mid))
            .or_default()
            .push(&j.meta);
    }
    db.execute("DELETE FROM val_evidence_view", [])?;
    let mut insert=db.prepare("INSERT INTO val_evidence_view(video,key,identity,size,stamp,mid,meta,sources) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)")?;
    for r in rows {
        let history = hist.get(&r.key);
        let o = refs.get(&r.key);
        if o.is_some_and(|o| {
            o.account != r.account
                || o.root != r.root
                || o.size != Some(r.size)
                || o.busy
                || !is_uuid(&o.mid)
                || (!r.mid.is_empty() && o.mid != r.mid)
        }) {
            continue;
        }
        let job = direct.get(r.key.as_str()).copied();

        let old = history.filter(|h| h.account == r.account);
        let historical_id = old.map(|h| h.mid.to_ascii_lowercase());
        let prior_log = archive.get(&r.key);
        let (mid, assoc) = match &r.kind {
            Native::Group(id) => (id.as_str(), ""),
            Native::Record => {
                if let Some(o) = o {
                    (o.mid.as_str(), "")
                } else if let Some(id) = job {
                    (id, "log")
                } else if let Some(id) = historical_id.as_deref() {
                    (id, "history")
                } else if let Some(a) = prior_log {
                    (a.mid.as_str(), "archivedLog")
                } else {
                    continue;
                }
            }
        };
        let old = old.filter(|h| h.mid.eq_ignore_ascii_case(mid));
        let group = (r.account.clone(), mid.to_owned());
        let official: Vec<_> = current.get(&group).into_iter().flatten().collect();
        let records = logs
            .get(&(r.account.as_str(), r.root.as_str(), mid))
            .map(Vec::as_slice)
            .unwrap_or_default();
        let old_meta = old.map(|h| {
            let mut m = h.meta.clone();
            m["award"] = json!(h.award);
            m
        });
        let hist_rows: Vec<_> = old_meta.iter().collect();
        let log_history: Vec<_> = prior_log
            .filter(|a| a.mid.eq_ignore_ascii_case(mid))
            .into_iter()
            .flat_map(|a| a.meta.iter())
            .collect();
        let mut meta = json!({});
        let mut provenance = json!({});
        if !assoc.is_empty() {
            provenance["match"] = json!(assoc);
        }
        for &bundle in FIELDS {
            for (label, source) in [
                ("index", official.as_slice()),
                ("log", records),
                ("history", hist_rows.as_slice()),
                ("archivedLog", log_history.as_slice()),
            ] {
                let (candidate, blocked) = consensus(source, bundle);
                if blocked {
                    break;
                }
                let Some(v) = candidate else { continue };
                // A partial authoritative value must not silently disagree with a
                // lower-tier bundle. Never manufacture K/D/A by mixing sources.
                if label != "index"
                    && official.iter().any(|s| {
                        bundle.iter().any(|k| {
                            !missing(&s[*k]) && !crate::val_labels::equivalent(k, &s[*k], &v[*k])
                        })
                    })
                {
                    break;
                }
                if matches!(label, "history" | "archivedLog")
                    && records.iter().any(|s| {
                        bundle.iter().any(|k| {
                            !missing(&s[*k]) && !crate::val_labels::equivalent(k, &s[*k], &v[*k])
                        })
                    })
                {
                    break;
                }
                if label == "archivedLog"
                    && hist_rows.iter().any(|s| {
                        bundle.iter().any(|k| {
                            !missing(&s[*k]) && !crate::val_labels::equivalent(k, &s[*k], &v[*k])
                        })
                    })
                {
                    break;
                }
                for &k in bundle {
                    meta[k] = v[k].clone();
                }
                provenance[bundle[0]] = json!(label);
                break;
            }
        }
        // A folder by itself is not a source of agent/stats.
        if provenance.as_object().is_some_and(|v| !v.is_empty()) {
            insert.execute(params![
                r.id,
                r.key,
                r.fid,
                r.size,
                r.stamp,
                mid,
                meta.to_string(),
                provenance.to_string()
            ])?;
        }
    }
    Ok(())
}
pub(crate) fn merge(item: &mut Value, mid: String, meta: String, sources: String) {
    let (Ok(meta), Ok(provenance)) = (
        serde_json::from_str::<Value>(&meta),
        serde_json::from_str::<Value>(&sources),
    ) else {
        return;
    };
    if item["game"] != "val" || !is_uuid(&mid) {
        return;
    }
    if item["match"]
        .as_str()
        .is_some_and(|v| !v.is_empty() && !v.eq_ignore_ascii_case(&mid))
    {
        return;
    }
    let mut shown = json!({});
    if item["match"] == ""
        && matches!(
            provenance["match"].as_str(),
            Some("log" | "history" | "archivedLog")
        )
    {
        item["match"] = json!(mid);
        shown["match"] = provenance["match"].clone();
    }
    for &bundle in FIELDS {
        let Some(v) = extract(&meta, bundle) else {
            continue;
        };
        if bundle.iter().any(|k| {
            let old = &item[*k];
            !missing(old) && !crate::val_labels::equivalent(k, old, &v[*k])
        }) {
            continue;
        }
        let mut filled = false;
        for &k in bundle {
            if missing(&item[k]) {
                item[k] = v[k].clone();
                filled = true
            }
        }
        if filled {
            shown[bundle[0]] = provenance[bundle[0]].clone();
        }
    }
    if shown.as_object().is_some_and(|s| !s.is_empty()) {
        item["valorantSources"] = shown;
    }
}
