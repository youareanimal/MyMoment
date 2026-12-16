use crate::*;
use regex::Regex;
use std::sync::LazyLock;
use walkdir::WalkDir;
static GUID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$").unwrap());
static HASH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[0-9a-f]{32}$").unwrap());
static DATED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{8}-\d{6}(?:-.+)?$").unwrap());
fn name(p: &Path) -> &str {
    p.file_name().and_then(|x| x.to_str()).unwrap_or("")
}
fn decimal(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}
fn val_account(p: &Path) -> Option<&str> {
    name(p)
        .strip_prefix("wonderfulVideos")
        .filter(|s| decimal(s))
}
fn entries(p: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    p.read_dir()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && safe_directory(p))
}
pub(crate) fn sources(
    db: &Connection,
    mut all: BTreeMap<String, Source>,
    env: &Environment,
) -> Result<Vec<Source>> {
    let mut add = |game: &str, p: PathBuf| {
        if p.is_dir() && safe_directory(&p) {
            all.entry(file_key(&p))
                .or_insert_with(|| Source::auto(game, p));
        }
    };
    let mut bases = vec![
        env.videos.clone(),
        env.profile.join("AppData/ACLOS/aclos-highlight"),
    ];
    for drive in &env.drives {
        let game = drive.join("GameVideos");
        for alias in ["lol回放", "英雄联盟回放"] {
            add("lol", drive.join(alias));
        }
        for sub in entries(&game) {
            if GUID.is_match(name(&sub)) {
                add("lol", sub)
            }
        }
        bases.extend([drive.join("瓦回放"), game.join("瓦回放"), game]);
    }
    for p in &bases {
        add("lol", p.join("lolhighlight"));
        for sub in entries(p) {
            if val_account(&sub).is_some() {
                add("val", sub)
            }
        }
    }
    for s in all.values() {
        db.execute(
            "INSERT OR IGNORE INTO sources VALUES (?1,?2,0)",
            params![s.path.to_string_lossy(), s.game],
        )?;
    }
    let mut q = db.prepare("SELECT game,path,manual FROM sources ORDER BY manual,path")?;
    let out = q
        .query_map([], |r| {
            Ok(Source {
                game: r.get(0)?,
                path: PathBuf::from(r.get::<_, String>(1)?),
                manual: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}
pub(crate) struct Candidate {
    pub path: PathBuf,
    pub source: String,
    pub game: String,
    pub account: String,
    pub mid: String,
    pub kind: String,
    pub cover: String,
}
pub(crate) fn candidate(src: &Source, p: &Path, official: bool) -> Option<Candidate> {
    let ext = p.extension()?.to_str()?.to_ascii_lowercase();
    if ext != "mp4" && !(src.manual && ext == "webm") {
        return None;
    }
    let stem = p.file_stem()?.to_str()?;
    if stem.to_lowercase().starts_with("temp-merge-") {
        return None;
    }
    let parent = p.parent()?;
    let parent_name = name(parent);
    let record = parent_name.eq_ignore_ascii_case("record");
    let mut account = "";
    let mut mid = "";
    let mut ok = false;
    if src.game == "lol" {
        if let Some(d) = p
            .ancestors()
            .skip(1)
            .take(3)
            .find(|d| GUID.is_match(name(d)) || decimal(name(d)) && name(d).len() != 12)
        {
            account = name(d)
        }
        if parent_name.len() == 12 && decimal(parent_name) {
            mid = parent_name;
            ok = HASH.is_match(stem)
        }
        if record {
            ok = stem
                .strip_prefix("record")
                .is_some_and(|s| DATED.is_match(s) && s.len() == 15)
        }
    } else {
        account = p
            .ancestors()
            .skip(1)
            .take(3)
            .find_map(val_account)
            .unwrap_or_default();
        if GUID.is_match(parent_name) {
            mid = parent_name;
            ok = HASH.is_match(stem) || (DATED.is_match(stem) && !stem.contains("-template-"))
        }
        if val_account(parent).is_some() {
            ok = HASH.is_match(stem)
        }
        if record {
            ok = DATED.is_match(stem) && stem.len() == 15
        }
    }
    if !(official || src.manual || (ok && !account.is_empty())) {
        return None;
    }
    let cover = [
        p.with_extension("jpeg"),
        parent.join(format!("HEX_{stem}.jpeg")),
        p.with_extension("jpg"),
    ]
    .into_iter()
    .find(|q| regular(q))
    .map(|x| x.to_string_lossy().into_owned())
    .unwrap_or_default();
    let kind = if record {
        "独立录制"
    } else if !mid.is_empty() {
        "对局录像"
    } else {
        "本地录像"
    };
    Some(Candidate {
        path: p.to_path_buf(),
        source: src.path.to_string_lossy().into_owned(),
        game: src.game.clone(),
        account: account.into(),
        mid: mid.into(),
        kind: kind.into(),
        cover,
    })
}
pub(crate) fn collect(
    roots: &[Source],
    linked: &HashMap<String, bool>,
    rep: &mut Report,
) -> BTreeMap<String, Candidate> {
    let mut items = BTreeMap::new();
    for src in roots {
        if !safe_directory(&src.path) {
            rep.offline_sources += 1;
            continue;
        }
        let iter = WalkDir::new(&src.path)
            .follow_links(false)
            .follow_root_links(false)
            .max_depth(if src.manual { 14 } else { 5 })
            .into_iter()
            .filter_entry(|e| {
                !name(e.path()).starts_with(".mymoment-")
                    && !e.path_is_symlink()
                    && !is_reparse(e.path())
                    && (!e.file_type().is_dir()
                        || !matches!(
                            name(e.path()).to_lowercase().as_str(),
                            "videoexporttmp"
                                | "tmp"
                                | "temp"
                                | "render"
                                | "cache"
                                | "node_modules"
                                | ".git"
                                | "$recycle.bin"
                                | "system volume information"
                        ))
            });
        for e in iter {
            let Ok(e) = e else {
                rep.unreadable += 1;
                continue;
            };
            if !e.file_type().is_file() {
                continue;
            }
            let p = e.path();
            let key = file_key(p);
            if let Some(item) = candidate(src, p, linked.contains_key(&key)) {
                items.entry(key).or_insert(item);
            }
        }
    }
    items
}
