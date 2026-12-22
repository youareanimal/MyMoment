//! Match evidence from plaintext, local LoL logs. Projection only: a log
//! cannot manufacture an official file binding, a victory, a stat or a file.
use crate::{icreate, library, lol_sessions::Session, *};
use serde_json::{json, Value};
use std::sync::LazyLock;

pub(crate) fn replace_sessions(tx: &rusqlite::Transaction<'_>, sessions: &[Session]) -> Result<()> {
    tx.execute("DELETE FROM lol_local_sessions", [])?;
    let mut insert = tx.prepare("INSERT INTO lol_local_sessions(account,mid,hero,skin,start_ms,end_ms,reconnected,closed) VALUES(?,?,?,?,?,?,?,?)")?;
    for s in sessions {
        insert.execute(params![
            s.account,
            s.mid,
            s.hero,
            s.skin,
            s.start,
            s.end,
            s.reconnected,
            s.closed
        ])?;
    }
    Ok(())
}

pub(crate) fn read_sessions(db: &Connection) -> Result<Vec<Session>> {
    let mut q = db.prepare(
        "SELECT account,mid,hero,skin,start_ms,end_ms,reconnected,closed FROM lol_local_sessions",
    )?;
    let rows = q.query_map([], |r| {
        Ok(Session {
            account: r.get(0)?,
            mid: r.get(1)?,
            hero: r.get(2)?,
            skin: r.get(3)?,
            start: r.get(4)?,
            end: r.get(5)?,
            reconnected: r.get(6)?,
            closed: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

static NAMES: LazyLock<HashMap<String, Vec<String>>> = LazyLock::new(|| {
    let data: Value = serde_json::from_str(include_str!("../ui/lol-zh-cn.json"))
        .expect("bundled Chinese champion names");
    data["champions"]
        .as_object()
        .unwrap()
        .iter()
        .filter_map(|(champ, values)| {
            let a = values.as_array()?;
            let (id, title, name) = (
                a.first()?.as_str()?,
                a.get(1)?.as_str()?,
                a.get(2)?.as_str()?,
            );
            Some((
                champ.to_ascii_lowercase(),
                vec![
                    champ.clone(),
                    id.into(),
                    title.into(),
                    name.into(),
                    format!("{title} {name}"),
                    format!("{name} {title}"),
                ],
            ))
        })
        .collect()
});

fn missing_text(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "" | "-"
            | "—"
            | "–"
            | "未知"
            | "未记录"
            | "未识别"
            | "不明"
            | "unknown"
            | "null"
            | "none"
            | "n/a"
    )
}

/// Neither the Chinese display name, the alias nor a known skin may contradict
/// the local champion. Unknown meaningful strings are not silently overwritten.
pub(crate) fn agrees(meta: &Value, hero: &str, skin: Option<i64>) -> bool {
    let Some((_, base)) = lol_skins::champion_identity(hero) else {
        return false;
    };
    let names = NAMES.get(&hero.to_ascii_lowercase());
    ["hero", "heroEn"].iter().all(|f| match &meta[*f] {
        Value::Null => true,
        Value::String(x) => {
            missing_text(x)
                || x.trim().eq_ignore_ascii_case(hero)
                || names.is_some_and(|known| known.iter().any(|n| x.trim().eq_ignore_ascii_case(n)))
        }
        _ => false,
    }) && match &meta["skinId"] {
        Value::Null => true,
        v => v
            .as_i64()
            .is_some_and(|id| (base..base + 1000).contains(&id) && skin.is_none_or(|s| s == id)),
    }
}

#[derive(Default)]
struct Evidence<'a> {
    hero: Option<&'a str>,
    skin: Option<i64>,
    conflict: bool,
}
pub(crate) struct Recovery<'a> {
    facts: HashMap<(&'a str, &'a str), Evidence<'a>>,
}
impl<'a> Recovery<'a> {
    pub fn new(sessions: &'a [Session]) -> Self {
        let mut facts = HashMap::<_, Evidence>::new();
        for s in sessions {
            let f = facts
                .entry((s.account.as_str(), s.mid.as_str()))
                .or_default();
            if let Some(h) = s.hero.as_deref() {
                f.conflict |= f.hero.is_some_and(|old| !h.eq_ignore_ascii_case(old));
                f.hero = Some(h);
            }
            if let Some(skin) = s.skin {
                f.conflict |= f.skin.is_some_and(|old| old != skin);
                f.skin = Some(skin);
            }
        }
        Self { facts }
    }

    /// Only the original native clip (or a direct official binding) may gain
    /// match-level fields. Unknown/moved/stale keys remain untouched.
    pub fn project(
        &self,
        db: &Connection,
        item: &mut Value,
        origin: &Origin<'_>,
        match_meta: Option<&str>,
        aliases: &mut Option<std::collections::BTreeSet<String>>,
    ) -> Result<()> {
        if item["game"] != "lol"
            || item["online"] != true
            || item["hidden"] != false
            || !matches!(
                item["issue"].as_str(),
                Some("" | "无法识别名字" | "对局信息不完整")
            )
        {
            return Ok(());
        }
        let (Some(account), Some(mid)) = (item["account"].as_str(), item["match"].as_str()) else {
            return Ok(());
        };
        if mid.len() != 12 {
            return Ok(());
        }
        let mid = mid.to_string();
        let lower = account.to_ascii_lowercase();
        let Some(f) = self.facts.get(&(lower.as_str(), mid.as_str())) else {
            return Ok(());
        };
        let Some(hero) = f.hero.filter(|_| !f.conflict) else {
            return Ok(());
        };
        if !agrees(item, hero, f.skin) {
            return Ok(());
        }
        let linked = item["linked"] == true;
        if linked {
            if !origin
                .direct_account
                .is_some_and(|a| a.eq_ignore_ascii_case(&format!("lol:{account}")))
            {
                return Ok(());
            }
        } else {
            if origin.occupied
                || !origin.native(account, &mid)
                || icreate::key_has_alias_spelling(origin.key)
            {
                return Ok(());
            }
            if aliases.is_none() {
                *aliases = Some(icreate::legacy_official_aliases(db)?);
            }
            if aliases.as_ref().is_some_and(|a| a.contains(origin.key)) {
                return Ok(());
            }
        }
        // When the upstream match and the log disagree, no independent
        // corroboration exists for importing stats or overriding the display.
        let stats = match_meta.and_then(|s| serde_json::from_str::<Value>(s).ok());
        if stats.as_ref().is_some_and(|m| !agrees(m, hero, f.skin)) {
            return Ok(());
        }
        let kda = stats.as_ref().and_then(icreate::verified_kda);
        let can_fill_kda = !linked
            && kda.is_some()
            && ["kills", "deaths", "assists"]
                .iter()
                .any(|f| item[*f].is_null());
        if item["issue"] != "无法识别名字"
            && !item["heroEn"].as_str().is_none_or(missing_text)
            && !(f.skin.is_some() && item["skinId"].is_null())
            && !can_fill_kda
        {
            return Ok(());
        }
        if !library::verified(db, item["id"].as_i64().unwrap_or(-1)).is_ok_and(|p| p == origin.path)
        {
            return Ok(());
        }
        let skin = f.skin;
        let hero = hero.to_owned();
        if item["issue"] == "无法识别名字" {
            item["issue"] = json!("");
        }
        if item["heroEn"].as_str().is_none_or(missing_text) {
            item["heroEn"] = json!(hero);
        }
        if item["skinId"].is_null() {
            if let Some(skin) = skin {
                item["skinId"] = json!(skin);
            }
        }
        if !linked {
            if let Some([k, d, a]) = kda {
                let fields = [("kills", k), ("deaths", d), ("assists", a)];
                if fields
                    .iter()
                    .all(|(f, n)| item[*f].is_null() || item[*f].as_i64() == Some(*n))
                {
                    for (f, n) in fields {
                        if item[f].is_null() {
                            item[f] = json!(n);
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

pub(crate) struct Origin<'a> {
    pub path: &'a Path,
    pub source: &'a Path,
    pub key: &'a str,
    pub auto: bool,
    pub occupied: bool,
    pub direct_account: Option<&'a str>,
}
impl Origin<'_> {
    fn native(&self, account: &str, mid: &str) -> bool {
        if !self.auto
            || !local_path(self.path)
            || !local_path(self.source)
            || file_key(self.path) != self.key
            || !self
                .path
                .extension()
                .is_some_and(|v| v.eq_ignore_ascii_case("mp4"))
        {
            return false;
        }
        let Some(folder) = self.path.parent() else {
            return false;
        };
        let Some(owner) = folder.parent() else {
            return false;
        };
        let name = |p: &Path| {
            p.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_owned()
        };
        let source = file_key(self.source);
        name(folder) == mid
            && name(owner).eq_ignore_ascii_case(account)
            && self
                .path
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            && (file_key(owner) == source || owner.parent().is_some_and(|p| file_key(p) == source))
    }
}
