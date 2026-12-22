//! Only this application's SQLite index is writable by the scanner.
mod aclos;
mod val_evidence;
mod val_history;
mod val_log_history;
mod val_job_logs;
mod val_labels;
pub mod artwork;
pub mod artwork_status;
mod discover;
mod icreate;
mod lol_skins;
mod lol_sessions;
mod lol_pairing;
mod lol_recovery;
mod library;
pub mod media;
pub mod relocate;
pub mod settings;
pub mod upgrade;
pub mod portable_update;
use anyhow::{ensure, Context, Result};
pub use library::*;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File, Metadata},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone)]
pub struct Environment {
    pub profile: PathBuf,
    pub videos: PathBuf,
    pub roaming: PathBuf,
    pub drives: Vec<PathBuf>,
}
impl Environment {
    pub fn system() -> Result<Self> {
        let profile = dirs::home_dir().context("用户目录不可用")?;
        let videos = dirs::video_dir().unwrap_or_else(|| profile.join("Videos"));
        let roaming = dirs::config_dir().context("AppData 不可用")?;
        #[cfg(windows)]
        let drives = (b'C'..=b'Z')
            .map(|x| PathBuf::from(format!("{}:\\", x as char)))
            .filter(|d| local_path(d))
            .collect();
        #[cfg(not(windows))]
        let drives = vec![];
        Ok(Self {
            profile,
            videos,
            roaming,
            drives,
        })
    }
}
pub fn default_home() -> Result<PathBuf> {
    Ok(dirs::data_local_dir()
        .context("LocalAppData 不可用")?
        .join("MyMoment"))
}
pub fn open(home: &Path) -> Result<Connection> {
    let home = std::path::absolute(home)?;
    // Resolve only the existing parent. Do not create an index inside a client tree.
    let parent = home
        .ancestors()
        .find(|p| p.exists())
        .context("索引位置不可用")?;
    ensure!(
        output_directory(&dunce::canonicalize(parent)?) && !parent.ancestors().any(is_reparse),
        "请选择本机独立的索引目录"
    );
    fs::create_dir_all(&home)?;
    let home = dunce::canonicalize(&home)?;
    ensure!(output_directory(&home), "索引目录不可用");
    for name in [
        "library.db",
        "library.db-shm",
        "library.db-wal",
        "library.db-journal",
    ] {
        let p = home.join(name);
        ensure!(
            p.symlink_metadata().is_err() || regular(&p),
            "索引文件不能使用链接"
        );
    }
    let db = Connection::open(home.join("library.db"))?;
    db.busy_timeout(std::time::Duration::from_secs(15))?;
    db.execute_batch(include_str!("schema.sql"))?;
    Ok(db)
}
#[derive(Clone, Serialize)]
pub struct Source {
    pub game: String,
    pub path: PathBuf,
    pub manual: bool,
}
impl Source {
    fn auto(game: &str, path: PathBuf) -> Self {
        Self {
            game: game.into(),
            path,
            manual: false,
        }
    }
}
pub fn file_key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").to_lowercase()
}
pub fn stamp(m: &Metadata) -> i64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or_default()
}
pub fn is_reparse(p: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        p.symlink_metadata()
            .map(|m| m.file_attributes() & 0x400 != 0)
            .unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        p.is_symlink()
    }
}
pub fn local_path(p: &Path) -> bool {
    if !p.is_absolute()
        || p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(pre)) = p.components().next() else {
            return false;
        };
        let Prefix::Disk(d) = pre.kind() else {
            return false;
        };
        let drive = [d as u16, 58, 92, 0];
        // GetDriveTypeW only reads the drive kind and takes a NUL-terminated root.
        let ty = unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(drive.as_ptr()) };
        if !matches!(ty, 2 | 3 | 6)
            || p.components()
                .skip(1)
                .any(|c| c.as_os_str().to_string_lossy().contains(':'))
        {
            return false;
        }
    }
    true
}
pub fn safe_directory(p: &Path) -> bool {
    local_path(p) && p.is_dir() && !p.ancestors().any(is_reparse)
}
pub fn regular(p: &Path) -> bool {
    p.is_file() && !is_reparse(p)
}
const NATIVE_RECORD_GRACE_NS: i64 = 180_000_000_000;
fn native_continuous_record(game: &str, path: &Path) -> bool {
    if !path.extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("mp4")) {
        return false;
    }
    let Some(dir) = path.parent() else { return false };
    if !dir.file_name().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("record")) {
        return false;
    }
    let account = dir.parent().and_then(Path::file_name).and_then(|s| s.to_str()).unwrap_or("");
    let account = account.to_ascii_lowercase();
    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { return false };
    let lower = stem.to_ascii_lowercase();
    let date = match game {
        "val" if account.strip_prefix("wonderfulvideos").is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())) => lower.as_str(),
        "lol" if account.len() == 36 && account.bytes().enumerate().all(|(i,b)| if matches!(i,8|13|18|23) { b==b'-' } else { b.is_ascii_hexdigit() }) => {
            let Some(date) = lower.strip_prefix("record") else { return false };
            date
        }
        _ => return false,
    };
    date.len() == 15 && chrono::NaiveDateTime::parse_from_str(date,"%Y%m%d-%H%M%S").is_ok()
}
fn postpone_native_record(prev: bool, linked: bool, game: &str, path: &Path, now: i64, modified: i64) -> bool {
    !prev && !linked && native_continuous_record(game,path) && now.saturating_sub(modified) < NATIVE_RECORD_GRACE_NS
}
pub fn identity(p: &Path) -> Result<String> {
    let f = File::open(p)?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::*;
        let mut i = BY_HANDLE_FILE_INFORMATION::default();
        // The handle stays open for the call. Only volume and file indices are used.
        if unsafe { GetFileInformationByHandle(f.as_raw_handle(), &mut i) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        return Ok(format!(
            "{:x}:{:08x}{:08x}",
            i.dwVolumeSerialNumber, i.nFileIndexHigh, i.nFileIndexLow
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = f.metadata()?;
        Ok(format!("{}:{}", m.dev(), m.ino()))
    }
}
#[derive(Default, Serialize, Debug)]
pub struct IndexSummary {
    /// Counts index source files, not matches, clips or recording files.
    pub checked: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub partial: usize,
    pub rejected: usize,
    pub unavailable: bool,
    pub reasons: Vec<&'static str>,
}
impl IndexSummary {
    fn note(&mut self, reason: &'static str) {
        if !self.reasons.contains(&reason) { self.reasons.push(reason); }
    }
}
#[derive(Default, Serialize, Debug)]
pub struct Report {
    pub lol_index: IndexSummary,
    pub val_index: IndexSummary,
    pub total: i64,
    pub lol: i64,
    pub val: i64,
    pub linked: i64,
    pub file_only: i64,
    pub abnormal: i64,
    pub bytes: i64,
    pub offline: i64,
    pub official_rows: i64,
    pub lol_official: i64,
    pub lol_historical: i64,
    pub lol_events: i64,
    pub matches: i64,
    pub events: i64,
    pub posters: i64,
    pub reused: usize,
    pub probed: usize,
    pub pending: usize,
    pub unreadable: usize,
    pub offline_sources: usize,
    pub warnings: Vec<String>,
}
pub fn scan(db: &mut Connection, env: &Environment) -> Result<Report> {
    scan_progress(db,env,|_|())
}
/// UI phases only; scanner logic and disk writes are identical for CLI and desktop.
pub fn scan_progress(db:&mut Connection, env:&Environment, phase: impl Fn(u8)) -> Result<Report> {
    scan_core(db, env, phase, &lol_sessions::default_log_roots(env))
}
/// Same scanner used by the desktop library. Supplying explicit read-only
/// log roots allows fixtures to avoid host registry, drives and environment.
#[doc(hidden)]
pub fn scan_with_lol_log_roots(db:&mut Connection, env:&Environment, roots:&[PathBuf])->Result<Report> {
    scan_core(db, env, |_| (), roots)
}
fn scan_core(db:&mut Connection, env:&Environment, phase: impl Fn(u8), log_roots:&[PathBuf])->Result<Report> {
    let mut report = Report::default();
    phase(1);
    let acl = env.roaming.join("ACLOS/WonderfulDb");
    let mut known = if safe_directory(&acl) {
        aclos::refresh(db, &acl, &mut report)?
    } else {
        report.val_index.unavailable = true; report.val_index.note("未找到索引目录");
        report
            .warnings
            .push("ACLOS 录像库不可用，保留先前的关联信息".into());
        BTreeMap::new()
    };
    phase(2);
    icreate::refresh(
        db,
        &env.roaming.join("icreate-pc-lol/wonderfulDb"),
        &mut known,
        &mut report,
    )?;
    phase(3);
    let roots = discover::sources(db, known, env)?;
    let linked: HashMap<String, bool> = db
        .prepare("SELECT key,processing FROM official")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    phase(4);
    let mut items = discover::collect(&roots, &linked, &mut report);
    relocate::merge(db, &mut items, &linked, &mut report)?;
    icreate::historical(db, &items, &linked, &mut report)?;
    let skin_facts = lol_skins::facts(log_roots);
    lol_skins::save_display_names(db, &skin_facts)?;
    // Only derived facts go into the app's own index. Never change native file
    // associations, upstream match metadata or the game installation.
    let sessions = lol_sessions::load_sessions(log_roots);
    type Old = (i64, String, i64, i64, String, bool);
    let old: Vec<Old> = db
        .prepare("SELECT id,key,size,stamp,identity,online FROM videos")?
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let by_key: HashMap<_, _> = old.iter().map(|o| (&o.1, o)).collect();
    let mut moved: HashMap<_, _> = old
        .iter()
        .filter(|o| !items.contains_key(&o.1))
        .map(|o| ((o.4.clone(), o.2, o.3), o.0))
        .collect();
    let tx = db.transaction()?;
    lol_recovery::replace_sessions(&tx, &sessions)?;
    for o in &old {
        if o.5 && !items.contains_key(&o.1) {
            tx.execute("UPDATE videos SET online=0 WHERE id=?1", [o.0])?;
        }
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos() as i64;
    let mut accounts = HashSet::new();
    for (key, c) in items {
        let p = &c.path;
        let prev = by_key.get(&key);
        let Ok(meta) = p.metadata() else {
            report.unreadable += 1;
            continue;
        };
        let size = meta.len() as i64;
        let mt = stamp(&meta);
        if linked.get(&key) == Some(&true) || now.saturating_sub(mt).abs() < 3_000_000_000
            || postpone_native_record(prev.is_some(),linked.contains_key(&key),&c.game,p,now,mt)
        {
            report.pending += 1;
            continue;
        }
        let Ok(fid) = identity(p) else {
            report.unreadable += 1;
            continue;
        };
        if let Some(o) = prev {
            if o.2 == size && o.3 == mt && o.4 == fid {
                if !o.5 {
                    tx.execute("UPDATE videos SET online=1 WHERE id=?1", [o.0])?;
                }
                report.reused += 1;
                continue;
            }
        }
        let (info, issue) = match media::probe(p) {
            Ok(x) => (x, String::new()),
            Err(e) => (media::Info::default(), e.to_string()),
        };
        if !p
            .metadata()
            .is_ok_and(|m| stamp(&m) == mt && m.len() as i64 == size)
        {
            report.pending += 1;
            continue;
        }
        report.probed += 1;
        if prev.is_none() {
            if let Some(id) = moved.remove(&(fid.clone(), size, mt)) {
                tx.execute("UPDATE videos SET key=?1 WHERE id=?2", params![key, id])?;
            }
        }
        if !c.account.is_empty() {
            accounts.insert((c.game.clone(), c.account.clone()));
        }
        tx.execute("INSERT INTO videos(key,path,game,account,mid,kind,source,size,stamp,identity,duration,width,height,cover,issue)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
    ON CONFLICT(key) DO UPDATE SET path=excluded.path,game=excluded.game,account=excluded.account,mid=excluded.mid,kind=excluded.kind,source=excluded.source,size=excluded.size,stamp=excluded.stamp,identity=excluded.identity,duration=excluded.duration,width=excluded.width,height=excluded.height,cover=excluded.cover,issue=excluded.issue,digest=NULL,online=1",
    params![key,p.to_string_lossy(),c.game,c.account,c.mid,c.kind,c.source,size,mt,fid,info.duration,info.width,info.height,c.cover,issue])?;
    }
    for (game, acc) in accounts {
        tx.execute(
            "INSERT OR IGNORE INTO accounts(game,account) VALUES(?1,?2)",
            params![game, acc],
        )?;
    }
    // 这些标签由当次对局数据推导，先清掉旧值，让走快速路径的录像也能被
    // 重新判断；media::probe 产生的真实读取错误不在此列，保持原样。
    tx.execute(
        "UPDATE videos SET issue='' WHERE issue IN ('靶场','自定义游戏','无法识别名字','对局信息不完整')",
        [],
    )?;
    // 靶场、自定义游戏、无法识别的占位英雄名，以及缺少地图和模式的对局，
    // 都归入「异常文件」而不是从列表隐藏。
    tx.execute(
        "UPDATE videos SET issue='靶场' WHERE issue='' AND EXISTS (
            SELECT 1 FROM official o JOIN matches m ON m.account=o.account AND m.mid=o.mid
            WHERE o.key=videos.key AND o.size=videos.size
              AND (lower(coalesce(json_extract(m.meta,'$.mode'),''))='shootingrange'
                OR lower(coalesce(json_extract(m.meta,'$.map'),''))='rangev2')
        )",
        [],
    )?;
    tx.execute(
        "UPDATE videos SET issue='自定义游戏' WHERE issue='' AND EXISTS (
            SELECT 1 FROM official o JOIN matches m ON m.account=o.account AND m.mid=o.mid
            WHERE o.key=videos.key AND o.size=videos.size
              AND lower(coalesce(json_extract(m.meta,'$.mode'),'')) IN ('customgame','custom game','自定义游戏')
        )",
        [],
    )?;
    tx.execute(
        "UPDATE videos SET issue='无法识别名字' WHERE issue='' AND EXISTS (
            SELECT 1 FROM official o JOIN matches m ON m.account=o.account AND m.mid=o.mid
            WHERE o.key=videos.key AND o.size=videos.size
              AND (coalesce(json_extract(m.meta,'$.hero'),'')=''
                OR lower(coalesce(json_extract(m.meta,'$.hero'),''))='abilitydraftagent')
              AND NOT (coalesce(json_extract(m.meta,'$.map'),'')=''
                AND coalesce(json_extract(m.meta,'$.mode'),'')='')
        )",
        [],
    )?;
    // 官方对局缺少地图和模式时，把该对局的录像归入「异常文件」。
    tx.execute(
        "UPDATE videos SET issue='对局信息不完整' WHERE issue='' AND EXISTS (
            SELECT 1 FROM official o JOIN matches m ON m.account=o.account AND m.mid=o.mid
            WHERE o.key=videos.key AND o.size=videos.size
              AND coalesce(json_extract(m.meta,'$.map'),'')=''
              AND coalesce(json_extract(m.meta,'$.mode'),'')=''
        )",
        [],
    )?;
    val_history::prune(&tx)?;
    val_evidence::refresh(&tx, env)?;
    // A repaired VAL metadata label is not a media error. Keep invalid files,
    // training/custom games and every other game untouched.
    tx.execute("UPDATE videos SET issue='' WHERE game='val'
        AND issue IN ('无法识别名字','对局信息不完整') AND EXISTS (
          SELECT 1 FROM val_evidence_view ev WHERE ev.video=videos.id
           AND length(coalesce(json_extract(ev.meta,'$.hero'),''))>0
           AND (length(coalesce(json_extract(ev.meta,'$.map'),''))>0
                OR length(coalesce(json_extract(ev.meta,'$.mode'),''))>0)
           AND lower(coalesce(json_extract(ev.meta,'$.mode'),'')) NOT IN ('customgame','custom game','自定义游戏','shootingrange')
           AND lower(coalesce(json_extract(ev.meta,'$.map'),'')) <> 'rangev2')",[])?;
    tx.commit()?;
    phase(5);
    db.query_row("SELECT count(*),total(game='lol'),total(game='val'),total(o.key IS NOT NULL AND issue=''),total(o.key IS NULL AND issue=''),total(issue<>''),coalesce(sum(v.size),0),total(o.poster<>'') FROM videos v LEFT JOIN official o ON v.key=o.key AND v.size=o.size WHERE online AND NOT hidden",[],|r|{
    report.total=r.get(0)?;report.lol=r.get::<_,f64>(1)? as i64;report.val=r.get::<_,f64>(2)? as i64;report.linked=r.get::<_,f64>(3)? as i64;report.file_only=r.get::<_,f64>(4)? as i64;report.abnormal=r.get::<_,f64>(5)? as i64;report.bytes=r.get(6)?;report.posters=r.get::<_,f64>(7)? as i64;Ok(())
 })?;
    report.official_rows = db.query_row("SELECT count(*) FROM official", [], |r| r.get(0))?;
    report.matches = db.query_row("SELECT count(*) FROM matches", [], |r| r.get(0))?;
    report.lol_official = db.query_row(
        "SELECT count(*) FROM official WHERE account LIKE 'lol:%'",
        [],
        |r| r.get(0),
    )?;
    report.lol_events = db.query_row(
        "SELECT count(*) FROM events WHERE account LIKE 'lol:%'",
        [],
        |r| r.get(0),
    )?;
    report.lol_historical=db.query_row("SELECT count(*) FROM videos v JOIN lol_history h ON h.account=v.account AND h.mid=v.mid LEFT JOIN official o ON o.key=v.key WHERE v.game='lol' AND v.online AND NOT v.hidden AND o.key IS NULL AND v.issue=''",[],|r|r.get(0))?;
    report.events = db.query_row("SELECT count(*) FROM events", [], |r| r.get(0))?;
    report.offline = db.query_row("SELECT count(*) FROM videos WHERE online=0 AND NOT hidden", [], |r| {
        r.get(0)
    })?;
    report.offline -= library::transient_offline_ids(db)?.len() as i64;
    Ok(report)
}
