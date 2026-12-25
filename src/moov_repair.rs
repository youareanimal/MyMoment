//! Optional, local MP4 recovery. A missing moov is not an ordinary codec error.
//! The engine reads only independent working copies; successful repair exports
//! a NEW file, never changes the source or claims restoration of every sample.
use anyhow::{bail, ensure, Context, Result};
use rusqlite::Connection;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Cursor, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use url::Url;

mod provenance;
pub use provenance::import_recovered;
pub(crate) use provenance::{collect_imports,project};
#[cfg(windows)]
mod replace;
#[cfg(windows)]
pub use replace::replace_original;

const ENGINE_URL: &str = "https://github.com/anthwlock/untrunc/releases/download/latest/untrunc_x64.zip";
const ENGINE_SHA256: &str = "4d6af7944f524d868dba3600ceee02fee5398e9369acce8cf68a2b83de6fd422";
const ENGINE_SIZE: usize = 13_126_995;
const ENGINE_ROOT: &str = "untrunc_x64";
const ENGINE_FILES: &[(&str, u64, &str)] = &[
    ("AVCODEC-57.DLL", 24_300_544, "63d6aaa8ade3cc0449f4aadff105b3622f0d6a7215681dbf3bd707223878c1da"),
    ("AVFORMAT-57.DLL", 2_787_328, "55b8871102a54728b76e61d18bd2739d32cd650605fca27b3304bbe0437e3eec"),
    ("AVUTIL-55.DLL", 663_552, "c11b92d817529d53006eb67e09fafe15feb3870d700209570d2c63e49ec3cc9f"),
    ("LIBGCC_S_SEH-1.DLL", 149_364, "3776dae2a0a196651bc9a5f3e79cfdebcf7a63c7ac522a9b2f9b1604996e1e1b"),
    ("LIBSTDC++-6.DLL", 2_658_711, "d5f362b6956185e24af7c710ae9ed794af92ffa325e50a165c26a1a31f35d694"),
    ("LIBWINPTHREAD-1.DLL", 71_775, "1725ef0f43addfe0a9448371d7d805f2d6117137ca55e89dd939c5618e2acd23"),
    ("SWRESAMPLE-2.DLL", 376_832, "e391db3e9efe7fde5b329fa27f3d1797ab4fd266c3911a5482b3425cd04deda4"),
    ("untrunc-gui.exe", 898_560, "463fb513f5be76e076b5eac80b82f3d07e10686f456084dcdfbe208ac68104a9"),
    ("untrunc.exe", 564_224, "431d76b82481bacaac1256017c54c70704fdd28a02d9bc5928d537a8b59fc64d"),
];

#[derive(Clone, Serialize)]
pub struct Progress {
    pub stage: &'static str,
    pub received: u64,
    pub total: u64,
}

impl Progress {
    pub fn new(stage: &'static str) -> Self {
        Self { stage, received: 0, total: 0 }
    }
}

fn mp4(path: &Path) -> Result<()> {
    ensure!(
        crate::local_path(path) && crate::regular(path)
            && path.parent().is_some_and(crate::safe_directory)
            && path.extension().is_some_and(|x| x.eq_ignore_ascii_case("mp4")),
        "仅支持本机普通 MP4 文件，不支持链接或网络位置"
    );
    Ok(())
}

// Check both the index and live structure: an outdated diagnostic is not enough.
pub fn source(db: &Connection, id: i64) -> Result<PathBuf> {
    let source = crate::verified(db, id)?;
    let issue: String = db.query_row("SELECT issue FROM videos WHERE id=?1", [id], |r| r.get(0))?;
    ensure!(issue == "缺少 moov", "仅支持确实缺少 moov 的录像");
    mp4(&source)?;
    crate::media::missing_moov_brand(&source)?;
    // A still-recording MP4 often legitimately lacks its final moov. Require a
    // quiet period before attempting repair; copy_input verifies stability again.
    ensure!(std::time::SystemTime::now().duration_since(source.metadata()?.modified()?)
        .is_ok_and(|age|age>=Duration::from_secs(180)),
        "录像刚被修改，可能仍在录制，请至少三分钟后刷新再尝试");
    Ok(source)
}

// Bind each UI result to the exact committed source/output fingerprints.
// A caller receives a token only when history and provenance have committed.
#[derive(Serialize)]
struct RecordedResult {
    source_key:String, source_size:i64, source_stamp:i64, source_identity:String,
    output:String, output_size:i64, output_stamp:i64, output_identity:String,
}
impl RecordedResult {
    fn token(&self)->Result<String> {
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(self)?)))
    }
    fn validated_path(&self)->Result<PathBuf> {
        let output=PathBuf::from(&self.output);
        mp4(&output)?;
        let metadata=output.metadata()?;
        ensure!(metadata.len() as i64==self.output_size
            && crate::stamp(&metadata)==self.output_stamp
            && crate::identity(&output)?==self.output_identity,
            "修复副本已发生变化");
        crate::media::probe(&output)?;
        Ok(output)
    }
}
fn recorded(db:&Connection,id:i64)->Result<RecordedResult> {
    Ok(db.query_row(
        "SELECT h.source_key,h.size,h.stamp,h.identity,h.output,h.output_size,h.output_stamp,h.output_identity
        FROM moov_repair_history h JOIN videos v ON h.source_key=v.key AND h.size=v.size AND h.stamp=v.stamp AND h.identity=v.identity
        WHERE v.id=?1",[id],|r|Ok(RecordedResult{source_key:r.get(0)?,source_size:r.get(1)?,
            source_stamp:r.get(2)?,source_identity:r.get(3)?,output:r.get(4)?,output_size:r.get(5)?,
            output_stamp:r.get(6)?,output_identity:r.get(7)?})
    )?)
}
// Previous repair detection only. Never use the latest row by id for an action
// originating from a specific result screen.
pub fn already_repaired(db:&Connection,id:i64)->Option<PathBuf>{
    recorded(db,id).ok()?.validated_path().ok()
}
pub fn result_path(db:&Connection,id:i64,token:&str)->Result<PathBuf>{
    source(db,id)?;
    let record=recorded(db,id).context("所选修复结果没有有效登记")?;
    ensure!(!token.is_empty() && record.token()?==token,"所选修复结果已变化，请重新确认本次结果");
    record.validated_path()
}
pub fn record_repaired(db:&Connection,id:i64,output:&Path)->Result<String>{
    source(db,id)?;
    mp4(output)?;
    crate::media::probe(output)?;
    let metadata=output.metadata()?;
    let tx=db.unchecked_transaction()?;
    let changed=tx.execute("INSERT OR REPLACE INTO moov_repair_history(source_key,size,stamp,identity,output,output_size,output_stamp,output_identity)
        SELECT key,size,stamp,identity,?2,?3,?4,?5 FROM videos WHERE id=?1",
        rusqlite::params![id,output.to_string_lossy(),metadata.len() as i64,crate::stamp(&metadata),crate::identity(output)?])?;
    ensure!(changed==1,"原始录像已变化");
    provenance::record_export(&tx,id,output)?;
    let record=recorded(&tx,id)?;
    ensure!(record.validated_path()?==output,"本次修复结果登记不一致");
    let token=record.token()?;
    tx.commit()?;
    Ok(token)
}

fn compatible(source: &Path, reference: &Path) -> Result<crate::media::Info> {
    mp4(source)?;
    mp4(reference)?;
    ensure!(crate::identity(source)? != crate::identity(reference)?, "参考录像不能是损坏录像本身");
    ensure!(
        crate::media::missing_moov_brand(source)? == crate::media::healthy_mp4_brand(reference)?,
        "参考录像的 MP4 容器标识与损坏录像不同，请选择同游戏、同录制设置的正常录像"
    );
    crate::media::probe(reference)
}

pub fn validate_reference(source:&Path,reference:&Path)->Result<()> {
    compatible(source,reference).map(|_|())
}

/// An automatic candidate is tied to the current scanned file and its actual
/// track configuration. The original still has no moov; matching evidence is
/// sufficient for a conservative attempt, not proof of full recoverability.
#[derive(Debug)]
pub struct RepairReference {
    pub path:PathBuf,
    indexed_id:Option<i64>,
    profile:Option<Vec<u8>>,
}
impl RepairReference {
    pub fn automatic(&self)->bool { self.indexed_id.is_some() }
    pub fn manual(damaged:&Path,path:PathBuf)->Result<Self>{
        compatible(damaged,&path)?;
        Ok(Self{path,indexed_id:None,profile:None})
    }
    fn validate(&self,db:&Connection,damaged:&Path)->Result<()>{
        compatible(damaged,&self.path)?;
        if let Some(id)=self.indexed_id {
            ensure!(crate::verified(db,id)?==self.path,"自动参考录像已发生变化，请重新选择");
        }
        if let Some(profile)=&self.profile {
            ensure!(crate::media::repair_track_profile(&self.path)?==*profile,"自动参考的编码配置已变化");
        }
        Ok(())
    }
}
pub fn recommend_auto(db:&Connection,id:i64,source:&Path,decode:&dyn Fn(&Path)->Result<()>)->Result<RepairReference>{
    recommend_auto_cancellable(db,id,source,decode,&||false)
}
pub fn recommend_auto_cancellable(db:&Connection,id:i64,source:&Path,decode:&dyn Fn(&Path)->Result<()>,cancel:&dyn Fn()->bool)->Result<RepairReference>{
    checkpoint(cancel)?;
    ensure!(crate::verified(db,id)?==source,"原始录像已发生变化");
    let brand=crate::media::missing_moov_brand(source)?;
    ensure!(crate::media::explicit_repair_codec(&brand).is_some(),"损坏录像容器没有唯一明确的视频编码标识");
    let (game,account,kind,root,stamp):(String,String,String,String,i64)=db.query_row(
        "SELECT game,coalesce(account,''),coalesce(kind,''),coalesce(source,''),stamp FROM videos WHERE id=?1",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?;
    ensure!(!account.trim().is_empty()&&!kind.trim().is_empty()&&!root.trim().is_empty(),
        "缺少可确认的账号、录像类型或录像来源");
    let mut stmt=db.prepare(
        "SELECT v.id FROM videos v WHERE v.game=?1 AND v.online AND NOT v.hidden AND v.id<>?2
         AND v.issue='' AND v.duration>0 AND v.width>0 AND v.height>0
         AND lower(v.path) LIKE '%.mp4' AND v.account=?3 COLLATE NOCASE AND v.kind=?4
         AND v.source=?5 COLLATE NOCASE AND abs(v.stamp-?6)<=86400000000000
         AND NOT EXISTS(SELECT 1 FROM moov_repair_artifacts a WHERE a.key=v.key AND a.size=v.size AND a.stamp=v.stamp AND a.identity=v.identity)
         ORDER BY abs(v.stamp-?6),v.id LIMIT 129")?;
    let candidates:Vec<i64>=stmt.query_map(rusqlite::params![game,id,account,kind,root,stamp],|r|r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    ensure!(candidates.len()<=128,"同一时间范围内参考录像过多，无法安全确认录制配置");
    let mut configuration:Option<Vec<u8>>=None;
    let mut choice:Option<RepairReference>=None;
    for candidate in candidates {
        checkpoint(cancel)?;
        let Ok(path)=crate::verified(db,candidate)else{continue;};
        if compatible(source,&path).is_err(){continue;}
        // A matching brand with unreadable or ambiguous track settings is not
        // sufficient evidence to silently select a different candidate.
        let profile=crate::media::repair_track_profile(&path).context("同容器参考录像的实际编码配置无法确认")?;
        if let Some(first)=&configuration{
            ensure!(first==&profile,"同一录制范围内存在不同编码配置，请手动选择同参数录像");
        }else{configuration=Some(profile.clone());}
        if choice.is_none() && decode(&path).is_ok() {
            choice=Some(RepairReference{path,indexed_id:Some(candidate),profile:Some(profile)});
        }
    }
    checkpoint(cancel)?;
    choice.context("没有找到同游戏、账号、类型、来源及实际编码容器、采样时序均可核对的健康参考录像")
}

fn cache_path(home: &Path) -> PathBuf {
    home.join("moov-engine").join(format!("{ENGINE_SHA256}.zip"))
}

fn verified_zip(bytes: &[u8]) -> bool {
    bytes.len() == ENGINE_SIZE && hex::encode(Sha256::digest(bytes)) == ENGINE_SHA256
}

fn cached_zip(home: &Path) -> Option<Vec<u8>> {
    let path = cache_path(home);
    if !path.parent().is_some_and(crate::safe_directory) || !crate::regular(&path) {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(ENGINE_SIZE as u64 + 1).read_to_end(&mut bytes).ok()?;
    verified_zip(&bytes).then_some(bytes)
}

fn installed_paths(db:&Connection)->Vec<PathBuf> {
    let configured=db.query_row::<String,_,_>("SELECT value FROM preferences WHERE key='moov-engine-directory'",[],|r|r.get(0)).ok().map(PathBuf::from);
    let mut candidates=Vec::new();
    if let Some(path)=configured {candidates.push(path);}
    if let Some(paths)=std::env::var_os("PATH") {
        for path in std::env::split_paths(&paths).take(128) {
            if crate::safe_directory(&path)&&crate::regular(&path.join("untrunc.exe"))&&!candidates.contains(&path) {
                candidates.push(path);
            }
        }
    }
    candidates
}
fn validated_files(folder:&Path)->Result<Vec<(&'static str,Vec<u8>)>> {
    ensure!(crate::safe_directory(folder),"引擎目录不是本机普通文件夹");
    let mut files=vec![];
    for &(name,size,digest) in ENGINE_FILES.iter().filter(|(name,_,_)|*name!="untrunc-gui.exe") {
        let path=folder.join(name);
        ensure!(crate::regular(&path)&&path.metadata()?.len()==size,"安装文件缺失或与已验证构建不符");
        let mut bytes=Vec::with_capacity(size as usize);
        File::open(&path)?.take(size+1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64==size&&hex::encode(Sha256::digest(&bytes))==digest,"安装文件 SHA-256 与已验证构建不符");
        files.push((name,bytes));
    }
    Ok(files)
}
fn verified_existing(db:&Connection)->Option<(PathBuf,Vec<(&'static str,Vec<u8>)>)> {
    installed_paths(db).into_iter().find_map(|path|validated_files(&path).ok().map(|files|(path,files)))
}
pub fn configure_engine(db:&Connection,folder:&Path)->Result<bool> {
    ensure!(crate::safe_directory(folder),"请选择包含 untrunc.exe 的本机普通文件夹");
    ensure!(crate::regular(&folder.join("untrunc.exe")),"该文件夹没有 untrunc.exe");
    let valid=validated_files(folder).is_ok();
    // Remember even unknown versions for an explicit diagnostic; never run them.
    db.execute("INSERT OR REPLACE INTO preferences VALUES('moov-engine-directory',?1)",[folder.to_string_lossy()])?;
    Ok(valid)
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct EngineStatus {
    pub name: &'static str,
    pub build: &'static str,
    pub installed: bool,
    pub cache_installed: bool,
    pub source: &'static str,
    pub size: usize,
    pub location: PathBuf,
}
pub fn engine_status(home: &Path,db:&Connection) -> EngineStatus {
    let cache=cached_zip(home).is_some();
    let (source,location)=if cache {("cached",cache_path(home))}
        else if let Some((path,_))=verified_existing(db){("external",path)}
        else if let Some(path)=installed_paths(db).into_iter().next(){("unverified",path)}
        else{("missing",cache_path(home))};
    EngineStatus { name:"untrunc", build:"d286625 / 2026-12-03", installed:cache||source=="external",
        cache_installed:cache, source,size:ENGINE_SIZE, location }
}
pub fn remove_engine(home: &Path) -> Result<()> {
    let path = cache_path(home);
    match path.symlink_metadata() {Ok(_)=>{},Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(()),Err(e)=>return Err(e.into())}
    ensure!(path.parent().is_some_and(crate::safe_directory) && crate::regular(&path), "引擎缓存路径不安全");
    // Never recursively remove a directory or touch other app/user files.
    fs::remove_file(path)?;
    Ok(())
}


fn redirect(location: &str) -> Option<Url> {
    let u = Url::parse(location).ok()?;
    (u.scheme() == "https" && u.port().is_none() && u.username().is_empty()
        && u.password().is_none() && u.fragment().is_none()
        && matches!(u.host_str(), Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com" | "github-releases.githubusercontent.com"))).then_some(u)
}

// No shell, no arbitrary URL, no executable is accepted from the UI.
// The upstream rolling tag is only a location: exact reviewed SHA-256 and size
// are pinned in our version. A changed release fails closed.
fn engine_agent(url: &str) -> Result<ureq::Agent> {
    crate::upgrade::agent(Duration::from_secs(600), url)
}
fn checkpoint(cancel:&dyn Fn()->bool)->Result<()> {
    ensure!(!cancel(),"用户已取消修复，原文件不变");
    Ok(())
}
fn download_engine(progress: &dyn Fn(Progress),cancel:&dyn Fn()->bool) -> Result<Vec<u8>> {
    let mut current = Url::parse(ENGINE_URL)?;
    progress(Progress {stage:"download",received:0,total:ENGINE_SIZE as u64});
    for _ in 0..5 {
        checkpoint(cancel)?;
        let client=engine_agent(current.as_str())?;
        let response = client.get(current.as_str()).set("Accept-Encoding", "identity").call()
            .map_err(|_| anyhow::anyhow!("无法下载官方修复引擎，请检查网络后重试"))?;
        if matches!(response.status(), 301 | 302 | 303 | 307 | 308) {
            current = response.header("Location").and_then(redirect).context("修复引擎下载跳转不受信任")?;
            continue;
        }
        ensure!(response.status() == 200, "修复引擎下载失败");
        if let Some(size) = response.header("Content-Length") {
            ensure!(size.parse::<usize>().ok() == Some(ENGINE_SIZE), "官方引擎包已变更；请升级 MyMoment");
        }
        let mut reader = response.into_reader().take(ENGINE_SIZE as u64 + 1);
        let mut bytes = Vec::with_capacity(ENGINE_SIZE);
        let mut buf = [0u8; 65536];
        loop {
            checkpoint(cancel)?;
            let n = reader.read(&mut buf).context("修复引擎下载中断")?;
            if n == 0 { break; }
            bytes.extend_from_slice(&buf[..n]);
            ensure!(bytes.len() <= ENGINE_SIZE, "修复引擎包超过可信大小");
            progress(Progress {stage:"download",received:bytes.len() as u64,total:ENGINE_SIZE as u64});
        }
        checkpoint(cancel)?;
        progress(Progress::new("verify-engine"));
        ensure!(verified_zip(&bytes), "修复引擎 SHA-256 不匹配；已拒绝执行，请升级 MyMoment");
        return Ok(bytes);
    }
    bail!("修复引擎下载跳转过多")
}

fn engine_zip(home: &Path, allow_download: bool, progress: &dyn Fn(Progress),cancel:&dyn Fn()->bool) -> Result<Vec<u8>> {
    if let Some(bytes) = cached_zip(home) { return Ok(bytes); }
    ensure!(allow_download, "尚未安装修复引擎");
    let bytes = download_engine(progress,cancel)?;
    checkpoint(cancel)?;
    let path = cache_path(home);
    let parent = path.parent().context("引擎缓存目录无效")?;
    ensure!(crate::safe_directory(home), "应用数据目录不安全");
    if !parent.exists() { fs::create_dir(parent)?; }
    ensure!(crate::safe_directory(parent), "引擎缓存目录不安全");
    if path.exists() { ensure!(crate::regular(&path), "引擎缓存路径不安全"); }
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(&bytes)?;
    temp.as_file().sync_all()?;
    // The one app-owned cache file may be replaced ONLY after full verification.
    temp.persist(&path).map_err(|e| e.error)?;
    Ok(bytes)
}

fn unpack_engine(bytes: &[u8], folder: &Path) -> Result<PathBuf> {
    ensure!(verified_zip(bytes), "修复引擎校验失败");
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() == ENGINE_FILES.len() + 1, "修复引擎 ZIP 内容与预期不符");
    fs::create_dir(folder.join(ENGINE_ROOT))?;
    let mut seen = std::collections::HashSet::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        ensure!(entry.unix_mode().is_none_or(|m| m & 0o170000 != 0o120000), "引擎 ZIP 不允许链接");
        let entry_name = entry.name().context("引擎 ZIP 文件名无效")?.into_owned();
        if entry_name == "untrunc_x64/" && entry.is_dir() { continue; }
        let name = entry_name.strip_prefix("untrunc_x64/").context("引擎 ZIP 路径不受信任")?.to_owned();
        let expected = ENGINE_FILES.iter().find(|(file, _, _)| *file == name)
            .context("引擎 ZIP 文件不在可信清单中")?.1;
        ensure!(!entry.is_dir() && entry.size() == expected && seen.insert(name.clone()), "引擎 ZIP 文件重复或大小不符");
        let target = folder.join(ENGINE_ROOT).join(&name);
        let mut out = OpenOptions::new().write(true).create_new(true).open(&target)?;
        let copied = io::copy(&mut entry.by_ref().take(expected + 1), &mut out)?;
        ensure!(copied == expected, "引擎 ZIP 解压数据不完整");
    }
    ensure!(seen.len() == ENGINE_FILES.len(), "缺少修复引擎文件");
    validated_files(&folder.join(ENGINE_ROOT))?;
    Ok(folder.join(ENGINE_ROOT).join("untrunc.exe"))
}

// Preserve source bytes and reject a file being actively rewritten. Original
// inputs never appear in the engine's command-line arguments.
fn cancellable_copy(input:&mut impl Read,output:&mut impl Write,cancel:&dyn Fn()->bool)->Result<u64> {
    let mut total=0u64;
    let mut buf=vec![0u8;1024*1024];
    loop {
        checkpoint(cancel)?;
        let n=input.read(&mut buf)?;
        if n==0 {break;}
        output.write_all(&buf[..n])?;
        total+=n as u64;
    }
    Ok(total)
}
fn copy_input(path: &Path, dest: &Path,cancel:&dyn Fn()->bool) -> Result<()> {
    mp4(path)?;
    let before = path.metadata()?;
    let fid = crate::identity(path)?;
    let mut original = File::open(path)?;
    let mut out = OpenOptions::new().write(true).create_new(true).open(dest)?;
    let count = cancellable_copy(&mut original, &mut out,cancel)?;
    out.sync_all()?;
    let after = path.metadata()?;
    ensure!(count == before.len() && after.len() == before.len()
        && crate::stamp(&before) == crate::stamp(&after) && crate::identity(path)? == fid,
        "录像复制期间发生变化，请停止录制后刷新重试");
    Ok(())
}

fn run_engine(executable: &Path, work: &Path,cancel:&dyn Fn()->bool) -> Result<()> {
    checkpoint(cancel)?;
    let mut command = Command::new(executable);
    command.current_dir(work).args(["-n", "-dst", "recovered.mp4", "reference.mp4", "damaged.mp4"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Do not search a third-party PATH for DLLs. The pinned executable
        // and required libraries are in its own fresh directory.
        command.creation_flags(0x08000000).env_remove("PATH");
    }
    let mut child = command.spawn().context("无法启动官方修复引擎")?;
    let deadline = Instant::now() + Duration::from_secs(1800);
    loop {
        if cancel() {
            let _=child.kill();let _=child.wait();
            bail!("用户已取消修复，原文件不变");
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                ensure!(status.success(), "引擎未能修复录像；请尝试另一段相同录制参数的参考录像");
                return Ok(());
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(200)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                bail!("修复引擎已停止（超时或运行异常），原文件保留")
            }
        }
    }
}

fn export_new(recovered: &Path, source: &Path, destination: &Path,cancel:&dyn Fn()->bool) -> Result<PathBuf> {
    ensure!(crate::output_directory(destination), "请选择游戏、系统及配置目录以外的本地文件夹");
    let name = source.file_stem().context("录像文件名无效")?.to_string_lossy();
    let mut temp = tempfile::NamedTempFile::new_in(destination)?;
    cancellable_copy(&mut File::open(recovered)?, &mut temp,cancel)?;
    temp.as_file().sync_all()?;
    // The completed output is published without clobbering ANY existing path.
    for n in 1..=999 {
        checkpoint(cancel)?;
        let suffix = if n == 1 { "_repaired".into() } else { format!("_repaired_{n}") };
        let output = destination.join(format!("{name}{suffix}.mp4"));
        match temp.persist_noclobber(&output) {
            Ok(_) => return Ok(output),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => temp = e.file,
            Err(e) => return Err(e.error.into()),
        }
    }
    bail!("目标目录同名文件过多")
}

pub struct PreparedEngine {
    _temporary: tempfile::TempDir,
    executable: PathBuf,
}
pub fn prepare_engine(home: &Path, db:&Connection, allow_download: bool, progress: &dyn Fn(Progress),cancel:&dyn Fn()->bool) -> Result<PreparedEngine> {
    // Cached verified package, then already-installed compatible CLI + required DLLs.
    // Never execute a PATH candidate in place; copy only exact verified bytes.
    let cached=cached_zip(home);
    let existing=if cached.is_none(){verified_existing(db)}else{None};
    let bytes = if let Some(bytes)=cached {Some(bytes)} else if existing.is_none(){Some(engine_zip(home,allow_download,progress,cancel)?)} else{None};
    let cache = cache_path(home);
    let folder = cache.parent().context("引擎缓存目录无效")?;
    ensure!(crate::safe_directory(home),"应用数据目录不安全");
    if !folder.exists(){fs::create_dir(folder)?;}
    ensure!(crate::safe_directory(folder), "引擎缓存目录不安全");
    progress(Progress::new("extract-engine"));
    let temporary = tempfile::Builder::new().prefix(".run-").tempdir_in(folder)?;
    let executable = if let Some(bytes)=bytes {
        unpack_engine(&bytes, temporary.path())?
    }else{
        let (_,files)=existing.context("已安装引擎文件发生变化")?;
        let root=temporary.path().join(ENGINE_ROOT);
        fs::create_dir(&root)?;
        for (name,bytes) in files {
            OpenOptions::new().write(true).create_new(true).open(root.join(name))?.write_all(&bytes)?;
        }
        root.join("untrunc.exe")
    };
    checkpoint(cancel)?;
    Ok(PreparedEngine {_temporary:temporary, executable})
}

pub fn repair(
    db: &Connection, id: i64, reference: &RepairReference, destination: &Path,
    engine: &PreparedEngine, progress: &dyn Fn(Progress), decode: &dyn Fn(&Path) -> Result<()>,cancel:&dyn Fn()->bool,
) -> Result<PathBuf> {
    reference.validate(db,&source(db,id)?)?;
    repair_with_profile(db, id, &reference.path, destination, progress, decode, cancel, reference.profile.as_deref(), &|work| {
        progress(Progress::new("repair"));
        run_engine(&engine.executable, work,cancel)
    })
}

fn check_space(destination: &Path, damaged: &Path, reference: &Path) -> Result<()> {
    // Two input copies, reconstructed MP4 and final atomic export temp file,
    // plus headroom for the index. No promise of exact engine output size.
    let needed = damaged.metadata()?.len().saturating_mul(4)
        .saturating_add(reference.metadata()?.len()).saturating_add(128 * 1024 * 1024);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let path: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut available = 0u64;
        ensure!(unsafe {GetDiskFreeSpaceExW(path.as_ptr(), &mut available, std::ptr::null_mut(), std::ptr::null_mut())} != 0,
            "无法检查修复目标磁盘空间");
        ensure!(available >= needed, "修复目标磁盘空间不足（需要保存临时副本和新录像）");
    }
    #[cfg(not(windows))]
    let _ = (destination, needed);
    Ok(())
}

// Safe destination preflight before asking for an alternative. Recheck before
// every actual copy: space, directory permissions and protection can change.
pub fn destination_ready(destination:&Path,damaged:&Path,reference:&Path)->Result<()>{
    ensure!(crate::output_directory(destination),"原目录属于受保护或不可安全访问的位置");
    check_space(destination,damaged,reference)?;
    let test=tempfile::Builder::new().prefix(".mymoment-repair-check-").tempdir_in(destination)
        .context("目录不可写，无法创建独立的修复临时目录")?;
    test.close().context("无法安全移除临时目录")?;
    Ok(())
}
pub fn default_destination(damaged:&Path,reference:&Path)->Result<PathBuf>{
    let directory=damaged.parent().context("无法确定原始录像目录")?;
    destination_ready(directory,damaged,reference)?;
    Ok(directory.to_owned())
}
#[cfg(test)]
fn repair_with(
    db: &Connection, id: i64, reference: &Path, destination: &Path,
    progress: &dyn Fn(Progress), decode: &dyn Fn(&Path) -> Result<()>,cancel:&dyn Fn()->bool,
    engine: &dyn Fn(&Path) -> Result<()>,
) -> Result<PathBuf> {
    repair_with_profile(db,id,reference,destination,progress,decode,cancel,None,engine)
}
fn repair_with_profile(
    db: &Connection, id: i64, reference: &Path, destination: &Path,
    progress: &dyn Fn(Progress), decode: &dyn Fn(&Path) -> Result<()>,cancel:&dyn Fn()->bool,
    expected_profile:Option<&[u8]>, engine: &dyn Fn(&Path) -> Result<()>,
) -> Result<PathBuf> {
    checkpoint(cancel)?;
    let damaged = source(db, id)?;
    let reference_info = compatible(&damaged, reference)?;
    ensure!(crate::output_directory(destination), "请选择游戏、系统及配置目录以外的本地文件夹");
    // Using an exclusive new directory and copies makes a failed repair safe.
    check_space(destination,&damaged, reference)?;
    let job = tempfile::Builder::new().prefix(".mymoment-repair-").tempdir_in(destination)?;
    progress(Progress::new("copy"));
    copy_input(&damaged, &job.path().join("damaged.mp4"),cancel)?;
    copy_input(reference, &job.path().join("reference.mp4"),cancel)?;
    // Repeat the checks on the actual copies used by the engine.
    compatible(&job.path().join("damaged.mp4"), &job.path().join("reference.mp4"))?;
    if let Some(expected)=expected_profile {
        ensure!(crate::media::repair_track_profile(&job.path().join("reference.mp4"))?.as_slice()==expected,
            "参考录像编码配置在准备副本期间发生变化");
    }
    checkpoint(cancel)?;
    engine(job.path())?;
    checkpoint(cancel)?;
    progress(Progress::new("validate"));
    let recovered = job.path().join("recovered.mp4");
    mp4(&recovered).context("引擎没有生成有效录像")?;
    let info = crate::media::probe(&recovered).context("修复结果未通过 MP4 结构校验")?;
    ensure!(info.width == reference_info.width && info.height == reference_info.height, "修复录像与参考分辨率不符");
    if let Some(expected)=expected_profile {
        ensure!(crate::media::repair_track_profile(&recovered)?.as_slice()==expected,
            "修复结果的编码配置或采样时序与自动参考不一致，请手动选择同参数录像");
    }
    decode(&recovered).context("修复结果未能通过视频帧解码校验；请换用同录制参数的参考录像")?;
    checkpoint(cancel)?;
    ensure!(source(db,id)? == damaged, "原始录像已变化，请刷新后重试");
    progress(Progress::new("export"));
    export_new(&recovered, &damaged, destination,cancel)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn atom(tag: &[u8;4], data: Vec<u8>) -> Vec<u8> {
        [((data.len()+8) as u32).to_be_bytes().to_vec(),tag.to_vec(),data].concat()
    }
    fn fixture(broken: bool) -> Vec<u8> {
        let ftyp = atom(b"ftyp", b"isom\0\0\0\0avc1".to_vec());
        let mdat = atom(b"mdat",vec![1;128]);
        if broken { return [ftyp,mdat].concat(); }
        let mut mvhd=vec![0;20]; mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());mvhd[16..20].copy_from_slice(&8000u32.to_be_bytes());
        let mut hdlr=vec![0;12];hdlr[8..12].copy_from_slice(b"vide");
        let mut stsd=vec![0;44];stsd[40..42].copy_from_slice(&1920u16.to_be_bytes());stsd[42..44].copy_from_slice(&1080u16.to_be_bytes());
        [ftyp,mdat,atom(b"moov",[atom(b"mvhd",mvhd),atom(b"trak",atom(b"mdia",[atom(b"hdlr",hdlr),atom(b"minf",atom(b"stbl",atom(b"stsd",stsd)))].concat()))].concat())].concat()
    }
    fn encoded_fixture(config:u8) -> Vec<u8> {
        encoded_fixture_clock(config,30_000,&[(240,1000)])
    }
    fn encoded_fixture_clock(config:u8,scale:u32,runs:&[(u32,u32)]) -> Vec<u8> {
        let ftyp=atom(b"ftyp",b"isom\0\0\0\0avc1".to_vec());
        let mdat=atom(b"mdat",vec![1;128]);
        let mut mvhd=vec![0;20];
        mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mvhd[16..20].copy_from_slice(&8000u32.to_be_bytes());
        let mut hdlr=vec![0;12];hdlr[8..12].copy_from_slice(b"vide");
        let mut visual=vec![0;78];
        visual[24..26].copy_from_slice(&1920u16.to_be_bytes());
        visual[26..28].copy_from_slice(&1080u16.to_be_bytes());
        visual.extend(atom(b"avcC",vec![1,100,0,config]));
        let mut stsd=vec![0;8];
        stsd[4..8].copy_from_slice(&1u32.to_be_bytes());
        stsd.extend(atom(b"avc1",visual));
        let mut mdhd=vec![0;24];
        mdhd[12..16].copy_from_slice(&scale.to_be_bytes());
        let ticks:u32=runs.iter().map(|&(n,d)|n*d).sum();
        mdhd[16..20].copy_from_slice(&ticks.to_be_bytes());
        let mut stts=vec![0;4];
        stts.extend((runs.len() as u32).to_be_bytes());
        for &(n,d) in runs { stts.extend(n.to_be_bytes());stts.extend(d.to_be_bytes()); }
        let mut stsz=vec![0;4];
        stsz.extend(1u32.to_be_bytes());
        stsz.extend(runs.iter().map(|&(n,_)|n).sum::<u32>().to_be_bytes());
        let trak=atom(b"trak",atom(b"mdia",[atom(b"mdhd",mdhd),atom(b"hdlr",hdlr),
            atom(b"minf",atom(b"stbl",[atom(b"stsd",stsd),atom(b"stts",stts),atom(b"stsz",stsz)].concat()))].concat()));
        [ftyp,mdat,atom(b"moov",[atom(b"mvhd",mvhd),trak].concat())].concat()
    }
    fn insert(db: &Connection, id: i64, path: &Path, issue: &str) {
        fs::File::options().write(true).open(path).unwrap()
            .set_modified(std::time::UNIX_EPOCH+Duration::from_secs(1_700_000_000)).unwrap();
        let m=path.metadata().unwrap();
        db.execute("INSERT INTO videos(id,key,path,game,account,kind,size,stamp,identity,duration,width,height,issue,online,hidden)
            VALUES(?1,?2,?3,'lol','test','test',?4,?5,?6,8000,1920,1080,?7,1,0)",
            rusqlite::params![id,crate::file_key(path),path.to_str().unwrap(),m.len() as i64,crate::stamp(&m),crate::identity(path).unwrap(),issue]).unwrap();
    }
    #[test]
    fn repair_entry_requires_live_missing_moov_and_exports_non_overwriting_copy() {
        let root=tempfile::tempdir().unwrap();let dest=root.path().join("exports");fs::create_dir(&dest).unwrap();
        let damaged=root.path().join("damage.mp4");let reference=root.path().join("ref.mp4");
        fs::write(&damaged,fixture(true)).unwrap();fs::write(&reference,fixture(false)).unwrap();
        let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");insert(&db,2,&reference,"");
        assert!(recommend_auto(&db,1,&damaged,&|_|Ok(())).is_err(),"missing source and a synthetic incomplete track must not trigger automatic repair");
        assert!(source(&db,2).is_err());
        fs::write(dest.join("damage_repaired.mp4"),b"existing").unwrap();
        let result=repair_with(&db,1,&reference,&dest,&|_|{},&|p| {
            assert!(crate::media::probe(p).is_ok());Ok(())
        },&||false,&|job| {
            assert_eq!(fs::read(job.join("damaged.mp4")).unwrap(),fixture(true));
            assert_eq!(fs::read(job.join("reference.mp4")).unwrap(),fixture(false));
            fs::write(job.join("recovered.mp4"),fixture(false))?;Ok(())
        }).unwrap();
        assert_eq!(result,dest.join("damage_repaired_2.mp4"));
        assert_eq!(fs::read(&damaged).unwrap(),fixture(true));
        assert_eq!(fs::read(&reference).unwrap(),fixture(false));
        assert_eq!(fs::read(dest.join("damage_repaired.mp4")).unwrap(),b"existing");
        assert_eq!(dest.read_dir().unwrap().count(),2);
        assert!(already_repaired(&db,1).is_none());
        record_repaired(&db,1,&result).unwrap();
        assert_eq!(already_repaired(&db,1),Some(result.clone()));
        fs::write(&result,b"changed").unwrap();
        assert!(already_repaired(&db,1).is_none());
        assert_eq!(db.query_row::<String,_,_>("SELECT issue FROM videos WHERE id=1",[],|r|r.get(0)).unwrap(),"缺少 moov");
    }
    #[test]
    fn automatic_reference_and_default_output_preserve_safety_with_ambiguous_candidates() {
        let root=tempfile::tempdir().unwrap();
        let damaged=root.path().join("damage.mp4");
        let healthy=root.path().join("same.mp4");
        let alternative=root.path().join("same-alternative.mp4");
        let other_account=root.path().join("other-account.mp4");
        let other_game=root.path().join("other-game.mp4");
        let other_kind=root.path().join("other-kind.mp4");
        let other_root=root.path().join("other-root.mp4");
        let ambiguous=root.path().join("ambiguous.mp4");
        fs::write(&damaged,fixture(true)).unwrap();
        fs::write(&healthy,encoded_fixture(31)).unwrap();
        fs::write(&alternative,encoded_fixture(31)).unwrap();
        for p in [&other_account,&other_game,&other_kind,&other_root,&ambiguous]{
            fs::write(p,encoded_fixture(42)).unwrap();
        }
        let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");
        for (id,p) in [(2,&healthy),(3,&other_account),(4,&other_game),(5,&other_kind),(6,&other_root),(7,&ambiguous),(8,&alternative)]{
            insert(&db,id,p,"");
        }
        db.execute("UPDATE videos SET source=?1",[root.path().to_string_lossy()]).unwrap();
        db.execute("UPDATE videos SET account='other' WHERE id=3",[]).unwrap();
        db.execute("UPDATE videos SET game='val' WHERE id=4",[]).unwrap();
        db.execute("UPDATE videos SET kind='other' WHERE id=5",[]).unwrap();
        db.execute("UPDATE videos SET source='other' WHERE id=6",[]).unwrap();
        assert!(recommend_auto(&db,1,&damaged,&|_|Ok(())).unwrap_err().to_string().contains("不同编码配置"));
        // The same codec/sample description and resolution are insufficient:
        // 15 FPS and 30 FPS must not be silently treated as the same profile.
        fs::write(&ambiguous,encoded_fixture_clock(31,30_000,&[(120,2000)])).unwrap();
        db.execute("DELETE FROM videos WHERE id=7",[]).unwrap();
        insert(&db,7,&ambiguous,"");
        db.execute("UPDATE videos SET source=?1 WHERE id=7",[root.path().to_string_lossy()]).unwrap();
        assert_ne!(crate::media::repair_track_profile(&healthy).unwrap(),crate::media::repair_track_profile(&ambiguous).unwrap());
        assert!(recommend_auto(&db,1,&damaged,&|_|Ok(())).unwrap_err().to_string().contains("不同编码配置"));
        fs::write(&ambiguous,encoded_fixture_clock(31,30_000,&[(119,1000),(1,2000)])).unwrap();
        assert!(crate::media::repair_track_profile(&ambiguous).is_err(),"variable frame duration is not safe for automatic matching");
        db.execute("UPDATE videos SET hidden=1 WHERE id=7",[]).unwrap();
        let cancelled=std::cell::Cell::new(false);
        assert!(recommend_auto_cancellable(&db,1,&damaged,&|_|{cancelled.set(true);Ok(())},&||cancelled.get()).is_err());
        let reference=recommend_auto(&db,1,&damaged,&|_|Ok(())).unwrap();
        assert!(reference.automatic());
        assert_eq!(reference.path,healthy);
        let next=recommend_auto(&db,1,&damaged,&|p|if p==healthy.as_path(){bail!("first cannot decode")}else{Ok(())}).unwrap();
        assert_eq!(next.path,alternative);
        assert!(recommend_auto(&db,1,&damaged,&|_|bail!("none can decode")).is_err());
        reference.validate(&db,&damaged).unwrap();
        let destination=default_destination(&damaged,&reference.path).unwrap();
        assert_eq!(destination,root.path());
        assert_eq!(root.path().read_dir().unwrap().count(),8,"preflight must not leave a temp directory");
        fs::write(destination.join("damage_repaired.mp4"),b"existing").unwrap();
        let exported=repair_with_profile(&db,1,&reference.path,&destination,&|_|{},&|_|Ok(()),&||false,reference.profile.as_deref(),&|job|{
            fs::write(job.join("recovered.mp4"),encoded_fixture(31))?;Ok(())
        }).unwrap();
        assert_eq!(exported,destination.join("damage_repaired_2.mp4"));
        assert_eq!(fs::read(&damaged).unwrap(),fixture(true));
        assert_eq!(fs::read(destination.join("damage_repaired.mp4")).unwrap(),b"existing");
        assert!(repair_with_profile(&db,1,&reference.path,&destination,&|_|{},&|_|Ok(()),&||false,
            reference.profile.as_deref(),&|job|{fs::write(job.join("recovered.mp4"),encoded_fixture_clock(31,30_000,&[(120,2000)]))?;Ok(())}).is_err());
        assert!(!destination.join("damage_repaired_3.mp4").exists(),"a mismatched clock must not be exported");
        let protected=root.path().join("ACLOS");
        fs::create_dir(&protected).unwrap();
        let protected_file=protected.join("bad.mp4");
        fs::write(&protected_file,fixture(true)).unwrap();
        assert!(default_destination(&protected_file,&reference.path).is_err());
        assert_eq!(protected.read_dir().unwrap().count(),1);
        // Failure to identify the exact codec in a generic brand requires the
        // manual path even if all library metadata and time are the same.
        assert!(crate::media::explicit_repair_codec(b"isom\0\0\0\0mp42").is_none());
        assert!(crate::media::explicit_repair_codec(b"isom\0\0\0\0avc1hvc1").is_none());
        db.execute("UPDATE videos SET account='' WHERE id=1",[]).unwrap();
        assert!(recommend_auto(&db,1,&damaged,&|_|Ok(())).is_err());
        assert!(RepairReference::manual(&damaged,healthy.clone()).is_ok());
        // The reference fingerprint can change after selection; neither the
        // previously selected live file nor its different copied profile is used.
        fs::write(&healthy,encoded_fixture(42)).unwrap();
        assert!(reference.validate(&db,&damaged).is_err());
        assert!(repair_with_profile(&db,1,&healthy,&destination,&|_|{},&|_|Ok(()),&||false,reference.profile.as_deref(),&|_|panic!("changed profile must not reach engine")).is_err());
        assert_eq!(fs::read(&damaged).unwrap(),fixture(true));
    }
    #[test]
    fn result_token_cannot_reuse_an_earlier_export_after_registration_failure_or_new_export() {
        let root=tempfile::tempdir().unwrap();
        let damaged=root.path().join("damage.mp4");
        let a=root.path().join("a.mp4");
        let b=root.path().join("b.mp4");
        fs::write(&damaged,fixture(true)).unwrap();
        fs::write(&a,fixture(false)).unwrap();
        fs::write(&b,fixture(false)).unwrap();
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");
        let token_a=record_repaired(&db,1,&a).unwrap();
        assert_eq!(result_path(&db,1,&token_a).unwrap(),a);
        // Fail the second export's transaction after writing the history row.
        db.execute_batch("CREATE TRIGGER fail_artifact BEFORE INSERT ON moov_repair_artifacts
            BEGIN SELECT RAISE(ABORT,'synthetic registration failure'); END;").unwrap();
        assert!(record_repaired(&db,1,&b).is_err());
        assert_eq!(already_repaired(&db,1),Some(a.clone()));
        assert!(result_path(&db,1,"").is_err());
        assert!(import_recovered(&db,1,"").is_err());
        assert!(b.exists());
        #[cfg(windows)] {
            let backup=root.path().join("backup");
            fs::create_dir(&backup).unwrap();
            assert!(replace_original(&db,1,"",&backup,&|_|Ok(())).is_err());
            assert_eq!(backup.read_dir().unwrap().count(),0);
        }
        db.execute_batch("DROP TRIGGER fail_artifact;").unwrap();
        let token_b=record_repaired(&db,1,&b).unwrap();
        assert_ne!(token_a,token_b);
        assert!(result_path(&db,1,&token_a).is_err());
        assert!(import_recovered(&db,1,&token_a).is_err());
        #[cfg(windows)] {
            let backup=root.path().join("backup");
            assert!(replace_original(&db,1,&token_a,&backup,&|_|Ok(())).is_err());
            assert_eq!(backup.read_dir().unwrap().count(),0);
        }
        assert_eq!(result_path(&db,1,&token_b).unwrap(),b);
        assert_eq!(import_recovered(&db,1,&token_b).unwrap(),b);
        assert_eq!(fs::read(&damaged).unwrap(),fixture(true));
        fs::write(&b,b"changed").unwrap();
        assert!(result_path(&db,1,&token_b).is_err());
        assert!(import_recovered(&db,1,&token_b).is_err());
    }
    #[test]
    fn invalid_output_or_decode_failure_never_exports() {
        let root=tempfile::tempdir().unwrap();let dest=root.path().join("exports");fs::create_dir(&dest).unwrap();
        let damaged=root.path().join("damage.mp4");let reference=root.path().join("ref.mp4");
        fs::write(&damaged,fixture(true)).unwrap();fs::write(&reference,fixture(false)).unwrap();
        let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");
        assert!(repair_with(&db,1,&reference,&dest,&|_|{},&|_| Ok(()),&||false,&|job| {
            fs::write(job.join("recovered.mp4"),fixture(true))?;Ok(())
        }).is_err());
        assert!(repair_with(&db,1,&reference,&dest,&|_|{},&|_|bail!("decode failed"),&||false,&|job| {
            fs::write(job.join("recovered.mp4"),fixture(false))?;Ok(())
        }).is_err());
        let cancelled=std::cell::Cell::new(false);
        assert!(repair_with(&db,1,&reference,&dest,&|_|{},&|_|Ok(()),&||cancelled.get(),&|job| {
            fs::write(job.join("recovered.mp4"),fixture(false))?;cancelled.set(true);Ok(())
        }).is_err());
        assert_eq!(dest.read_dir().unwrap().count(),0);
        assert_eq!(fs::read(&damaged).unwrap(),fixture(true));
    }
    #[test]
    fn recovered_export_import_is_exact_and_preserves_only_verified_original_evidence() {
        let root=tempfile::tempdir().unwrap();
        let damaged=root.path().join("damage.mp4");let repaired=root.path().join("repaired.mp4");
        fs::write(&damaged,fixture(true)).unwrap();fs::write(&repaired,fixture(false)).unwrap();
        let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");
        let key=crate::file_key(&damaged);
        db.execute("INSERT INTO official(key,account,mid,size,extra) VALUES(?1,'lol:test','123456789012',?2,'{}')",
            rusqlite::params![key,damaged.metadata().unwrap().len() as i64]).unwrap();
        db.execute("INSERT INTO matches(account,mid,meta) VALUES('lol:test','123456789012',?1)",
            [r#"{"hero":"Ahri","mode":"排位","size":123,"issue":"fake"}"#]).unwrap();
        let token=record_repaired(&db,1,&repaired).unwrap();
        let mut items=std::collections::BTreeMap::new();collect_imports(&db,&mut items).unwrap();
        assert!(items.is_empty(),"export outside a scanned directory must not silently expand scanning");
        assert_eq!(import_recovered(&db,1,&token).unwrap(),repaired);
        collect_imports(&db,&mut items).unwrap();
        assert_eq!(items.len(),1);assert!(items.contains_key(&crate::file_key(&repaired)));
        let (official,meta):(bool,String)=db.query_row("SELECT official,meta FROM moov_repair_artifacts WHERE key=?1",[crate::file_key(&repaired)],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert!(official);
        let mut item=serde_json::json!({"game":"lol","linked":false,"size":999,"issue":""});
        project(&mut item,"lol","test","123456789012","对局录像",&meta,true);
        assert_eq!(item["linked"],false);assert_eq!(item["hero"],"Ahri");assert_eq!(item["size"],999);assert_eq!(item["issue"],"");
        assert_eq!(item["repairProvenance"],"修复录像 · 原始官方索引");
        fs::write(&repaired,b"changed").unwrap();items.clear();collect_imports(&db,&mut items).unwrap();
        assert!(items.is_empty(),"changed result must not be silently imported as the earlier repair");
    }

    #[cfg(windows)]
    #[test]
    fn replace_original_preserves_bad_backup_index_row_and_export() {
        let root=tempfile::tempdir().unwrap();let backup_dir=root.path().join("backup");fs::create_dir(&backup_dir).unwrap();
        let damaged=root.path().join("damage.mp4");let repaired=root.path().join("repaired.mp4");
        fs::write(&damaged,fixture(true)).unwrap();fs::write(&repaired,fixture(false)).unwrap();
        let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");
        db.execute("UPDATE videos SET favorite=1,collection='收藏' WHERE id=1",[]).unwrap();
        db.execute("INSERT INTO tags VALUES('标签')",[]).unwrap();
        db.execute("INSERT INTO video_tags VALUES(1,'标签')",[]).unwrap();
        let token=record_repaired(&db,1,&repaired).unwrap();
        let backup=replace_original(&db,1,&token,&backup_dir,&|p|crate::media::probe(p).map(|_|())).unwrap();
        assert_eq!(fs::read(&backup).unwrap(),fixture(true));
        assert_eq!(fs::read(&damaged).unwrap(),fixture(false));
        assert_eq!(fs::read(&repaired).unwrap(),fixture(false));
        let (id,star,collection,issue):(i64,bool,String,String)=db.query_row("SELECT id,favorite,collection,issue FROM videos WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        assert_eq!((id,star,collection.as_str(),issue.as_str()),(1,true,"收藏",""));
        assert_eq!(db.query_row::<String,_,_>("SELECT tag FROM video_tags WHERE video=1",[],|r|r.get(0)).unwrap(),"标签");
        assert!(result_path(&db,1,&token).is_err(),"replaced original is available from the library, not a stale result token");
    }

    #[cfg(windows)]
    #[test]
    fn replacement_validation_failure_restores_original_bytes() {
        let root=tempfile::tempdir().unwrap();let backup_dir=root.path().join("backup");fs::create_dir(&backup_dir).unwrap();
        let damaged=root.path().join("damage.mp4");let repaired=root.path().join("repaired.mp4");
        fs::write(&damaged,fixture(true)).unwrap();fs::write(&repaired,fixture(false)).unwrap();
        let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();
        insert(&db,1,&damaged,"缺少 moov");let token=record_repaired(&db,1,&repaired).unwrap();
        assert!(replace_original(&db,1,&token,&backup_dir,&|p|if p==damaged {bail!("synthetic post-replace decode failure")}else{Ok(())}).is_err());
        assert_eq!(fs::read(&damaged).unwrap(),fixture(true));
        assert_eq!(fs::read(&repaired).unwrap(),fixture(false));
        let backup=backup_dir.read_dir().unwrap().next().unwrap().unwrap().path();
        assert_eq!(fs::read(backup).unwrap(),fixture(true));
        assert_eq!(db.query_row::<String,_,_>("SELECT issue FROM videos WHERE id=1",[],|r|r.get(0)).unwrap(),"缺少 moov");
    }

    #[test]
    fn unrecognized_existing_engine_is_never_trusted() {
        let root=tempfile::tempdir().unwrap();
        let fake=root.path().join("installed");fs::create_dir(&fake).unwrap();
        fs::write(fake.join("untrunc.exe"),b"not a trusted executable").unwrap();
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        assert!(!configure_engine(&db,&fake).unwrap());
        assert!(validated_files(&fake).is_err());
        assert!(installed_paths(&db).contains(&fake));
        // No executable was launched and the pre-existing file is untouched.
        assert_eq!(fs::read(fake.join("untrunc.exe")).unwrap(),b"not a trusted executable");
    }
    #[test]
    fn engine_download_is_pinned_and_redirects_are_allowlisted() {
        assert!(!verified_zip(b"fake zip"));
        assert!(redirect("https://release-assets.githubusercontent.com/asset").is_some());
        for bad in ["http://release-assets.githubusercontent.com/asset","https://evil.example/asset","https://release-assets.githubusercontent.com.evil.example/asset","https://foo@release-assets.githubusercontent.com/asset","https://release-assets.githubusercontent.com:444/asset"] {
            assert!(redirect(bad).is_none(),"{bad}");
        }
    }
}
