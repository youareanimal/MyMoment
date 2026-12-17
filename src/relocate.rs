//! Reversible relocation of a pure, local recording folder. Only our own
//! registered NTFS junctions are accepted. Never follow arbitrary links.
use crate::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
    System::Diagnostics::ToolHelp::*,
};

#[derive(Clone, Debug)]
struct Entry {
    id: i64,
    src: PathBuf,
    dst: PathBuf,
    game: String,
    phase: String,
    manifest: String,
}
fn entries(db: &Connection) -> Result<Vec<Entry>> {
    let mut q = db.prepare("SELECT id,src,dst,game,phase,manifest FROM relocations")?;
    let r = q
        .query_map([], |r| {
            Ok(Entry {
                id: r.get(0)?,
                src: PathBuf::from(r.get::<_, String>(1)?),
                dst: PathBuf::from(r.get::<_, String>(2)?),
                game: r.get(3)?,
                phase: r.get(4)?,
                manifest: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(r)
}
fn aligned(src: &Path, dst: &Path) -> bool {
    src.parent().is_some_and(output_directory)
        && output_directory(dst)
        && is_reparse(src)
        && junction::get_target(src).is_ok_and(|v| {
            let target = v.to_string_lossy();
            let target = target.strip_prefix("Global\\").unwrap_or(&target);
            file_key(Path::new(target)) == file_key(dst)
        })
}
pub fn list(db: &Connection) -> Result<Value> {
    let a:Vec<_>=entries(db)?.into_iter().map(|e|json!({"id":e.id,"game":e.game,"src":e.src,"dst":e.dst,"phase":e.phase,"online":aligned(&e.src,&e.dst)})).collect();
    Ok(Value::Array(a))
}
pub fn targets(db: &Connection) -> Result<Vec<PathBuf>> {
    Ok(entries(db)?
        .into_iter()
        .filter(|e| aligned(&e.src, &e.dst))
        .map(|e| e.dst)
        .collect())
}
/// Keep the logical key, source grouping, and official joins. File access is
/// through the normal, non-reparse physical location only.
pub(crate) fn merge(
    db: &Connection,
    map: &mut BTreeMap<String, discover::Candidate>,
    linked: &HashMap<String, bool>,
    rep: &mut Report,
) -> Result<()> {
    for e in entries(db)? {
        if !aligned(&e.src, &e.dst) {
            rep.warnings.push(format!(
                "迁移 #{} 的原路径或目标不可用，请在存储管理中检查",
                e.id
            ));
            continue;
        }
        let source = Source::auto(&e.game, e.src.clone());
        for file in e.dst.read_dir()?.flatten() {
            let p = file.path();
            if !regular(&p)
                || !p
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
            {
                continue;
            }
            let logical = e.src.join(file.file_name());
            let key = file_key(&logical);
            if let Some(mut c) = discover::candidate(&source, &logical, linked.contains_key(&key)) {
                map.remove(&file_key(&p));
                c.path = p;
                c.cover = PathBuf::from(c.cover)
                    .file_name()
                    .map(|n| e.dst.join(n).to_string_lossy().into_owned())
                    .unwrap_or_default();
                map.insert(key, c);
            }
        }
    }
    Ok(())
}
fn quiet() -> Result<()> {
    // Snapshot of executable names only. No game process is opened.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        ensure!(snap != INVALID_HANDLE_VALUE, "无法确认游戏退出状态");
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Process32FirstW(snap, &mut entry);
        while found != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|x| *x == 0)
                .unwrap_or(entry.szExeFile.len());
            let exe = String::from_utf16_lossy(&entry.szExeFile[..end]).to_lowercase();
            if matches!(
                exe.as_str(),
                "wegame.exe"
                    | "icreatelol.exe"
                    | "recorder.exe"
                    | "leagueclient.exe"
                    | "leagueclientux.exe"
                    | "league of legends.exe"
                    | "无畏契约登录器.exe"
                    | "aclos-launcher.exe"
                    | "valorant.exe"
                    | "valorant-win64-shipping.exe"
                    | "aclos.exe"
            ) {
                CloseHandle(snap);
                anyhow::bail!("请先正常退出游戏、录制模块和 WeGame，再重试")
            }
            found = Process32NextW(snap, &mut entry);
        }
        let err = GetLastError();
        CloseHandle(snap);
        ensure!(err == ERROR_NO_MORE_FILES, "无法确认游戏退出状态");
    }
    Ok(())
}
fn read_only(p: &Path) -> Result<File> {
    ensure!(regular(p), "不支持链接或非常规文件");
    let m = p.metadata()?;
    ensure!(
        !m.permissions().readonly() && m.file_attributes() & 0x4006 == 0,
        "文件夹有只读、隐藏、系统或加密文件"
    );
    Ok(File::options()
        .read(true)
        .share_mode(1)
        .open(p)
        .context("录像可能正在写入")?)
}
fn checksum(p: &Path) -> Result<String> {
    let mut src = read_only(p)?;
    let mut hash = Sha256::new();
    std::io::copy(&mut src, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}
type Files = BTreeMap<String, (u64, i64)>;
type Manifest = BTreeMap<String, String>;
fn inventory(dir: &Path) -> Result<Files> {
    ensure!(output_directory(dir), "目录受保护或不是本地普通目录");
    let mut files = Files::new();
    for file in dir.read_dir()? {
        let file = file?;
        let name = file
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("文件名不可用"))?;
        let p = file.path();
        ensure!(regular(&p), "仅支持没有子目录或链接的纯录像目录");
        let mut f = read_only(&p)?;
        let m = f.metadata()?;
        match p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "mp4" => {
                ensure!(
                    !name.starts_with("temp-merge-") && media::probe(&p).is_ok(),
                    "含录制临时文件或异常视频，不能迁移"
                );
            }
            "jpeg" | "jpg" => {
                let mut magic = [0; 2];
                f.read_exact(&mut magic)?;
                ensure!(magic == [255, 216] && m.len() < 32_000_000, "封面格式异常");
            }
            _ => anyhow::bail!(
                "目录含事件数据或其他文件，只能复制归档。可选仅含 MP4 和 JPEG 的其他对局目录"
            ),
        }
        files.insert(name, (m.len(), stamp(&m)));
    }
    ensure!(!files.is_empty(), "目录为空");
    Ok(files)
}
fn digest_dir(dir: &Path, files: &Files) -> Result<Manifest> {
    files
        .keys()
        .map(|n| Ok((n.clone(), checksum(&dir.join(n))?)))
        .collect()
}
fn copy_checked(src: &Path, dst: &Path, files: &Files) -> Result<Manifest> {
    fs::create_dir(dst).context("目标目录已存在或不可写，请选择其他位置")?;
    ensure!(output_directory(dst), "目标不适合存放录像");
    let mut expected = Manifest::new();
    for (n, (size, _)) in files {
        let mut f = read_only(&src.join(n))?;
        let target = dst.join(n);
        let mut out = File::create_new(&target)?;
        let mut buf = vec![0u8; 1024 * 1024];
        let mut hash = Sha256::new();
        loop {
            let k = f.read(&mut buf)?;
            if k == 0 {
                break;
            }
            hash.update(&buf[..k]);
            out.write_all(&buf[..k])?;
        }
        out.set_modified(f.metadata()?.modified()?)?;
        out.sync_all()?;
        ensure!(out.metadata()?.len() == *size, "目标大小不一致");
        drop(out);
        let sig = hex::encode(hash.finalize());
        ensure!(checksum(&target)? == sig, "复制校验失败，原件保留");
        expected.insert(n.clone(), sig);
    }
    ensure!(
        &inventory(src)? == files && &inventory(dst)? == files,
        "复制中内容或文件时间变化，已保留原件"
    );
    Ok(expected)
}
fn clean_checked(dir: &Path, kept: &Path, manifest: &Manifest) -> Result<()> {
    // No recursive deletion. Stop on an unknown or changed file. Validate both
    // complete copies before removing any old file.
    ensure!(
        digest_dir(dir, &inventory(dir)?)? == *manifest
            && digest_dir(kept, &inventory(kept)?)? == *manifest,
        "文件发生变化，保留两份供核对"
    );
    for name in manifest.keys() {
        let _live = read_only(&kept.join(name))?;
        ensure!(
            output_directory(dir) && regular(&dir.join(name)),
            "目录发生变化"
        );
        fs::remove_file(dir.join(name))?;
    }
    fs::remove_dir(dir)?;
    Ok(())
}
fn idle_files(files: &Files) -> Result<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos() as i64;
    ensure!(
        files
            .values()
            .all(|(_, stamp)| now.saturating_sub(*stamp) > 60_000_000_000),
        "目录最近一分钟有写入，请稍后重试"
    );
    Ok(())
}
pub struct Plan {
    src: PathBuf,
    dst: PathBuf,
    game: String,
    files: Files,
}
impl Plan {
    pub fn describe(&self) -> String {
        format!("将整个录像目录迁至以下位置，含 {} 个文件，共 {:.2} GiB。\n\n原路径\n{}\n\n实际位置\n{}\n\n校验后会移除旧副本并在原路径创建 Windows 目录联接。之后对原路径的写入或删除会作用于新位置。目标盘离线时原路径不可用。可在存储管理中撤销。请确认已有备份且游戏和录制组件已退出。",self.files.len(),self.files.values().map(|v|v.0).sum::<u64>()as f64/1073741824.,self.src.display(),self.dst.display())
    }
}
fn validate_layout(src: &Path, game: &str) -> Result<()> {
    let basename = src.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let parent = src.parent().context("无上级目录")?;
    let account = parent.file_name().and_then(|s| s.to_str()).unwrap_or("");
    ensure!(
        output_directory(parent)
            && match game {
                "lol" =>
                    icreate::account_name(account)
                        && ((basename.len() == 12 && basename.bytes().all(|b| b.is_ascii_digit()))
                            || basename == "record"),
                "val" =>
                    account
                        .strip_prefix("wonderfulVideos")
                        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                        && (basename == "record"
                            || basename.len() == 36 && icreate::account_name(basename)),
                _ => false,
            },
        "只可迁移游戏的独立对局或 record 目录，其他位置请使用副本归档"
    );
    Ok(())
}
pub fn plan(db: &Connection, id: i64, folder: &Path) -> Result<Plan> {
    quiet()?;
    let file = verified(db, id)?;
    let src = file.parent().context("目录不可用")?.to_owned();
    let game: String = db.query_row("SELECT game FROM videos WHERE id=?1", [id], |r| r.get(0))?;
    validate_layout(&src, &game)?;
    ensure!(
        output_directory(folder) && !folder.starts_with(&src),
        "目标必须是独立的本地目录"
    );
    let dst = folder.join(format!(
        "MyMoment-{game}-{id}-{}",
        src.file_name().unwrap().to_string_lossy()
    ));
    ensure!(
        !dst.try_exists()? && dst.symlink_metadata().is_err(),
        "目标已存在，不覆盖"
    );
    for x in entries(db)? {
        ensure!(
            x.src != src && !folder.starts_with(x.dst),
            "该目录已有迁移记录"
        );
    }
    let files = inventory(&src)?;
    idle_files(&files)?;
    for n in files.keys().filter(|n| n.to_lowercase().ends_with(".mp4")) {
        let sibling:i64=db.query_row("SELECT id FROM videos WHERE key=?1 AND online AND NOT hidden AND issue='' AND game=?2",params![file_key(&src.join(n)),game],|r|r.get(0)).context("目录内有未收录、隐藏或异常录像，已阻止整目录移动")?;
        ensure!(verified(db, sibling)? == src.join(n), "文件路径已变化");
    }
    Ok(Plan {
        src,
        dst,
        game,
        files,
    })
}
fn temp(src: &Path, id: i64, role: &str) -> PathBuf {
    src.with_file_name(format!(".mymoment-{id}-{role}"))
}
fn swap(src: &Path, staged: &Path, previous: &Path) -> Result<()> {
    ensure!(
        previous.symlink_metadata().is_err(),
        "上次操作的副本仍在原处"
    );
    fs::rename(src, previous).context("无法切换原目录，未移除原件")?;
    if let Err(e) = fs::rename(staged, src) {
        fs::rename(previous, src).context("未能还原目录，请在存储管理中恢复")?;
        return Err(e.into());
    }
    Ok(())
}
pub fn execute(db: &Connection, p: Plan) -> Result<String> {
    quiet()?;
    ensure!(
        inventory(&p.src)? == p.files && p.dst.parent().is_some_and(output_directory),
        "目录变化，请重新选择"
    );
    let manifest = copy_checked(&p.src, &p.dst, &p.files)?;
    quiet()?;
    db.execute(
        "INSERT INTO relocations(src,dst,game,phase,manifest) VALUES(?1,?2,?3,'out',?4)",
        params![
            p.src.to_string_lossy(),
            p.dst.to_string_lossy(),
            p.game,
            serde_json::to_string(&manifest)?
        ],
    )?;
    let id = db.last_insert_rowid();
    let link = temp(&p.src, id, "link");
    let backup = temp(&p.src, id, "previous");
    junction::create(&p.dst, &link).context("无法建立 NTFS 联接，原目录仍在，目标副本已保留")?;
    ensure!(aligned(&link, &p.dst), "联接验证失败");
    ensure!(inventory(&p.src)? == p.files, "原目录发生变化");
    swap(&p.src, &link, &backup)?;
    if !aligned(&p.src, &p.dst)
        || !p.files.keys().all(|n| {
            matches!((identity(&p.src.join(n)),identity(&p.dst.join(n))),(Ok(a),Ok(b)) if a==b)
                && p.src.join(n).is_file()
        })
    {
        swap(&p.src, &backup, &link)?;
        anyhow::bail!("联接未通过验证，原目录已恢复")
    }
    db.execute("UPDATE relocations SET phase='active' WHERE id=?1", [id])?;
    Ok(match clean_checked(&backup, &p.dst, &manifest) {
        Ok(_) => "已迁移，原路径联接验证通过".to_owned(),
        Err(_) => format!("联接已生效，旧副本保留在 {}", backup.display()),
    })
}
fn lookup(db: &Connection, id: i64) -> Result<Entry> {
    let e = entries(db)?
        .into_iter()
        .find(|e| e.id == id)
        .context("迁移记录不存在")?;
    validate_layout(&e.src, &e.game)?;
    ensure!(
        e.dst
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("MyMoment-"))
            && e.dst.parent().is_some_and(output_directory),
        "目标目录不可用"
    );
    Ok(e)
}
pub fn describe_restore(db: &Connection, id: i64) -> Result<String> {
    let e = lookup(db, id)?;
    Ok(format!("恢复以下原路径？\n{}\n\n当前目标\n{}\n\n会核对文件，复制回原位置，成功后解除联接并移除已核对的迁移副本。若上次切换中断，将先恢复路径并保留额外副本。",e.src.display(),e.dst.display()))
}
pub fn restore(db: &Connection, id: i64) -> Result<String> {
    quiet()?;
    let e = lookup(db, id)?;
    if e.phase != "active" {
        if e.src.symlink_metadata().is_err() {
            let old = temp(
                &e.src,
                id,
                if e.phase == "out" {
                    "previous"
                } else {
                    "oldlink"
                },
            );
            ensure!(
                aligned(&old, &e.dst) || output_directory(&old),
                "待恢复路径不可用"
            );
            fs::rename(&old, &e.src)?;
        }
        if aligned(&e.src, &e.dst) {
            db.execute("UPDATE relocations SET phase='active' WHERE id=?1", [id])?;
        } else {
            let m: Manifest = serde_json::from_str(&e.manifest)?;
            ensure!(
                digest_dir(&e.src, &inventory(&e.src)?)? == m,
                "恢复前校验失败，已保留现场"
            );
            let link = temp(
                &e.src,
                id,
                if e.phase == "out" { "link" } else { "oldlink" },
            );
            if aligned(&link, &e.dst) {
                fs::remove_dir(&link)?;
            }
            db.execute("DELETE FROM relocations WHERE id=?1", [id])?;
        }
        return Ok("已恢复路径状态。额外副本保留，请检查存储管理".into());
    }
    ensure!(
        aligned(&e.src, &e.dst),
        "目录联接已更改或目标盘离线，已停止"
    );
    let files = inventory(&e.dst)?;
    idle_files(&files)?;
    let staged = temp(&e.src, id, "restored");
    let link = temp(&e.src, id, "oldlink");
    let old: Manifest = serde_json::from_str(&e.manifest)?;
    let current = digest_dir(&e.dst, &files)?;
    ensure!(
        old.iter().all(|(n, h)| current.get(n) == Some(h)),
        "原片缺失或发生变化，未切换目录，请先核对文件"
    );
    let manifest = copy_checked(&e.dst, &staged, &files)?;
    ensure!(
        old.iter().all(|(n, h)| manifest.get(n) == Some(h)),
        "部分原片已变化，保留目标与恢复副本供核对"
    );
    quiet()?;
    ensure!(aligned(&e.src, &e.dst), "原联接发生变化");
    db.execute(
        "UPDATE relocations SET phase='back',manifest=?2 WHERE id=?1",
        params![id, serde_json::to_string(&manifest)?],
    )?;
    swap(&e.src, &staged, &link)?;
    ensure!(
        output_directory(&e.src) && aligned(&link, &e.dst),
        "回迁校验失败，已保留两份"
    );
    fs::remove_dir(&link)?;
    db.execute("DELETE FROM relocations WHERE id=?1", [id])?;
    Ok(match clean_checked(&e.dst, &e.src, &manifest) {
        Ok(_) => "已回迁并解除目录联接".into(),
        Err(_) => format!("回迁已完成，旧副本保留在 {}", e.dst.display()),
    })
}
