//! Read-only plan, then explicit approval and fresh content verification. Cached
//! digests used by the duplicate-list UI are never trusted for deletion.
use crate::*;
use sha2::{Digest, Sha256};
use std::io::Read;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Item {
    pub id: i64,
    pub path: PathBuf,
    pub size: i64,
    pub stamp: i64,
    pub identity: String,
    pub reason: String,
}
#[derive(Clone, Serialize)]
pub struct Group {
    pub digest: String,
    pub keep: Item,
    pub remove: Vec<Item>,
    pub extra_keep: Vec<Item>,
}
#[derive(Clone, Serialize)]
pub struct Plan {
    pub groups: Vec<Group>,
    pub files: usize,
    pub bytes: u64,
    pub skipped: usize,
}
#[derive(Serialize)]
pub struct Outcome {
    pub path: PathBuf,
    pub status: &'static str,
    pub detail: String,
    pub bytes: u64,
}

fn fixed_local(p: &Path) -> bool {
    if !local_path(p) { return false; }
    #[cfg(windows)] {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix))=p.components().next() else{return false};
        let Prefix::Disk(d)=prefix.kind() else{return false};
        let root=[d as u16,58,92,0];
        // DRIVE_FIXED only: removable/network/RAM volumes cannot be assumed
        // to support the Windows recycle bin.
        unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(root.as_ptr()) == 3 }
    }
    #[cfg(not(windows))] { true }
}
fn within(p:&Path, root:&Path)->bool {
    let p=file_key(p);
    let root=file_key(root);
    let root=root.trim_end_matches('\\');
    p==root || p.strip_prefix(root).is_some_and(|s| s.starts_with('\\'))
}
fn protected_path(db:&Connection,p:&Path)->Result<bool>{
    if !p.parent().is_some_and(output_directory) {return Ok(true);}
    // Protect both sides of every relocation even if temporarily offline or
    // broken. Never delete a repaired recording or an archived export.
    let mut q=db.prepare("SELECT src FROM relocations UNION SELECT dst FROM relocations UNION SELECT value FROM preferences WHERE key='archive'")?;
    for path in q.query_map([],|r|r.get::<_,String>(0))? {
        if within(p,Path::new(&path?)){return Ok(true);}
    }
    Ok(false)
}
fn item(db:&Connection,id:i64)->Result<Item>{
    let path=verified(db,id)?;
    ensure!(fixed_local(&path),"非本机固定磁盘");
    let (size,stamp,identity,linked,valuable,media,lol):(i64,i64,String,bool,bool,bool,bool)=db.query_row(
        "SELECT v.size,v.stamp,v.identity,
         (COALESCE(v.mid,'')<>'' OR EXISTS(SELECT 1 FROM official o WHERE o.key=v.key) OR EXISTS(SELECT 1 FROM val_evidence_view e WHERE e.video=v.id)),
         (v.favorite OR COALESCE(v.collection,'')<>'' OR EXISTS(SELECT 1 FROM video_tags t WHERE t.video=v.id)
          OR EXISTS(SELECT 1 FROM moov_repair_artifacts a WHERE a.key=v.key)
          OR EXISTS(SELECT 1 FROM moov_repair_history h WHERE h.source_key=v.key) OR EXISTS(SELECT 1 FROM val_history h WHERE h.key=v.key)),
         (v.duration>0 AND v.width>0 AND v.height>0 AND COALESCE(v.issue,'')=''),v.game='lol'
         FROM videos v WHERE v.id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)))?;
    ensure!(size>0 && !identity.is_empty(),"录像为空或身份未知");
    let now=SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos() as i64;
    ensure!(stamp>0&&now.saturating_sub(stamp)>=180_000_000_000,"录像可能仍在写入");
    let reason=if protected_path(db,&path)? {"受保护、迁移或归档位置"}
        else if linked || (lol && crate::lol_pairing::possible_native_whole(&path)) {"保留对局关联资料"}
        else if valuable {"保留收藏、标签或修复资料"}
        else if !media {"非正常录像，保守保留"}
        else {""};
    Ok(Item{id,path,size,stamp,identity,reason:reason.into()})
}
fn open_locked(item:&Item, allow_delete:bool)->Result<File>{
    let mut opts=fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ,FILE_SHARE_DELETE};
        // Block content writes while hashing and through the entire operation;
        // keeper excludes both writes and deletes. Target permits Shell recycle.
        opts.share_mode(FILE_SHARE_READ | if allow_delete {FILE_SHARE_DELETE}else{0});
    }
    #[cfg(not(windows))] let _=allow_delete;
    let file=opts.open(&item.path)?;
    let m=file.metadata()?;
    ensure!(m.len() as i64==item.size && stamp(&m)==item.stamp && identity(&item.path)?==item.identity,"文件已变化");
    #[cfg(windows)] {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION};
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        ensure!(unsafe{GetFileInformationByHandle(file.as_raw_handle(),&mut info)}!=0,"无法校验文件身份");
        ensure!(format!("{:x}:{:08x}{:08x}",info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow)==item.identity,"文件句柄身份已变化");
        ensure!(info.nNumberOfLinks==1,"硬链接保守跳过");
        // Reject offline placeholder and encrypted, compressed or sparse files:
        // the preview's logical byte count must not be mistaken for allocated bytes.
        ensure!(info.dwFileAttributes & (0x1000|0x4000|0x800|0x200|0x400)==0,"非普通本机录像");
    }
    Ok(file)
}
fn hash(file:&mut File)->Result<String>{
    let mut sha=Sha256::new();let mut buf=vec![0u8;1024*1024];
    loop {let n=file.read(&mut buf)?;if n==0{break;}sha.update(&buf[..n]);}
    Ok(hex::encode(sha.finalize()))
}
fn fresh(db:&Connection,expected:&Item, delete:bool)->Result<File>{
    let actual=item(db,expected.id)?;
    ensure!(actual==*expected,"文件或关联资料已变化");
    if delete {ensure!(actual.reason.is_empty(),"该录像需要保留");}
    open_locked(&actual,delete)
}
pub fn plan(db:&Connection)->Result<Plan>{
    let rows:Vec<i64>=db.prepare("SELECT id FROM videos WHERE online AND NOT hidden AND size>0 AND size IN (SELECT size FROM videos WHERE online AND NOT hidden GROUP BY size HAVING count(*)>1) ORDER BY id")?
        .query_map([],|r|r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let mut groups:BTreeMap<(i64,String),Vec<Item>>=BTreeMap::new();
    let mut result=Plan{groups:vec![],files:0,bytes:0,skipped:0};
    for id in rows {
        match (||->Result<(Item,String)>{
            let i=item(db,id)?;let digest=hash(&mut open_locked(&i,false)?)?;
            ensure!(item(db,id)?==i,"文件已变化");Ok((i,digest))
        })(){
            Ok((i,h))=>groups.entry((i.size,h)).or_default().push(i),
            Err(_)=>result.skipped+=1,
        }
    }
    for ((_,digest),mut items) in groups.into_iter().filter(|(_,v)|v.len()>1) {
        // Prefer protected/linked/favorite data over unlinked untagged copies;
        // any additional valuable records are retained too.
        items.sort_by_key(|i|(i.reason.is_empty(),i.id));
        let keep=items.remove(0);
        let mut identities=HashSet::from([keep.identity.clone()]);
        let mut paths=HashSet::from([file_key(&keep.path)]);
        let mut remove=vec![];let mut extra_keep=vec![];
        for mut i in items {
            if !identities.insert(i.identity.clone()) || !paths.insert(file_key(&i.path)){
                // Never recycle the same physical file or path as another row.
                i.reason="同一文件身份或路径".into();extra_keep.push(i);
            }else if !i.reason.is_empty(){extra_keep.push(i);}
            else {result.files+=1;result.bytes=result.bytes.saturating_add(i.size as u64);remove.push(i);}
        }
        if !remove.is_empty() {
            result.groups.push(Group{digest,keep,remove,extra_keep});
        }
    }
    Ok(result)
}
// Execute only the in-memory plan returned before confirmation. Each group
// needs a still-valid, writer/delete-excluded keeper; each target is independently
// rehashed and checked immediately before passing to the recycle-only operation.
pub fn execute(db:&Connection,plan:Plan,mut recycle:impl FnMut(&Path)->Result<()>)->Vec<Outcome>{
    let mut results=vec![];
    let mut stopped=false;
    for g in plan.groups{
        let keeper=(||->Result<File>{
            let mut f=fresh(db,&g.keep,false)?;
            ensure!(hash(&mut f)?==g.digest,"保留录像内容已变化");
            Ok(f)
        })();
        for i in g.remove {
            let mut recycled=false;
            let attempt=(||->Result<()>{
                ensure!(!stopped,"回收失败或取消，后续项目保留");
                ensure!(keeper.is_ok(),"保留录像已变化或不可用，整组跳过");
                let mut f=fresh(db,&i,true)?;
                ensure!(hash(&mut f)?==g.digest,"清理录像内容已变化");
                ensure!(item(db,g.keep.id)?==g.keep && item(db,i.id)?==i,"路径或资料已变化");
                if let Err(error)=recycle(&i.path){stopped=true;return Err(error);}
                recycled=true;
                // Keep the read lock open through the Shell operation.
                drop(f);
                ensure!(matches!(i.path.symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound),"原路径仍存在，请检查");
                db.execute("UPDATE videos SET online=0,hidden=1 WHERE id=?1",[i.id])?;
                Ok(())
            })();
            let (status,detail)=match attempt{
                Ok(())=>("success","已移到 Windows 回收站".into()),
                Err(e) if recycled=>("warning",format!("回收操作已返回成功，但索引或路径确认未完成：{e:#}")),
                Err(e)=>("skipped",format!("{e:#}")),
            };
            results.push(Outcome{path:i.path,status,detail,bytes:if recycled{i.size as u64}else{0}});
        }
    }
    results
}

pub fn manual_plan(db:&Connection,ids:&[i64])->Result<Vec<Item>>{
    ensure!(!ids.is_empty()&&ids.len()<=500,"请选择 1–500 条录像");
    let mut out=vec![];
    for &id in ids {
        let i=item(db,id)?;
        ensure!(!protected_path(db,&i.path)?,"为保护客户端、迁移和归档位置，此录像仅允许隐藏：{}",i.path.display());
        ensure!(!out.iter().any(|v:&Item|v.identity==i.identity || file_key(&v.path)==file_key(&i.path)),"所选项包含相同文件身份");
        open_locked(&i,true)?;
        out.push(i);
    }
    Ok(out)
}
pub fn manual_execute(db:&Connection,items:Vec<Item>,mut recycle:impl FnMut(&Path)->Result<()>)->Vec<Outcome>{
    let mut outcomes=vec![];
    let mut stopped=false;
    for i in items{
        let mut completed=false;
        let result=(||->Result<()>{
            ensure!(!stopped,"回收失败或取消，后续项目保留");
            ensure!(!protected_path(db,&i.path)?,"受保护目录");
            ensure!(item(db,i.id)?==i,"文件身份、路径或资料已经变化");
            let lock=open_locked(&i,true)?;
            ensure!(item(db,i.id)?==i,"文件已变化");
            if let Err(error)=recycle(&i.path){stopped=true;return Err(error);}
            completed=true;
            drop(lock);
            ensure!(matches!(i.path.symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound),"原路径仍存在");
            db.execute("UPDATE videos SET online=0,hidden=1 WHERE id=?1",[i.id])?;
            Ok(())
        })();
        let (status,detail)=match result{
            Ok(())=>("success","已移到 Windows 回收站".into()),
            Err(e) if completed=>("warning",format!("回收操作已返回成功，索引或路径确认未完成：{e:#}")),
            Err(e)=>("skipped",format!("{e:#}"))
        };
        outcomes.push(Outcome{path:i.path,status,detail,bytes:if completed{i.size as u64}else{0}});
    }
    outcomes
}

#[cfg(test)]
mod tests{
    use super::*;
    fn fixture()->(tempfile::TempDir,Connection){
        let folder=tempfile::tempdir().unwrap();
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        (folder,db)
    }
    fn row(db:&Connection,dir:&Path,n:i64,data:&[u8],favorite:bool,mid:&str)->PathBuf{
        let path=dir.join(format!("{n}.mp4"));
        fs::write(&path,data).unwrap();
        File::options().write(true).open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(SystemTime::now()-std::time::Duration::from_secs(600))).unwrap();
        db.execute("INSERT INTO videos(id,key,path,game,account,mid,size,stamp,identity,duration,width,height,issue,favorite,digest) VALUES(?1,?2,?3,'lol','account',?4,?5,?6,?7,1,1,1,'',?8,'stale')",
            params![n,file_key(&path),path.to_string_lossy(),mid,data.len() as i64,stamp(&path.metadata().unwrap()),identity(&path).unwrap(),favorite]).unwrap();
        path
    }
    #[test]
    fn full_hash_not_cached_and_metadata_preserved(){
        let (dir,db)=fixture();
        let a=row(&db,dir.path(),1,b"data",false,"");
        let b=row(&db,dir.path(),2,b"data",true,"");
        let c=row(&db,dir.path(),3,b"dato",false,"");
        let d=row(&db,dir.path(),4,b"data",false,"mid");
        let p=plan(&db).unwrap();
        assert_eq!(p.files,1);assert_eq!(p.groups[0].keep.path,b);
        assert_eq!(p.groups[0].remove[0].path,a);
        assert_eq!(p.groups[0].extra_keep[0].path,d);
        // Simulated cancellation; actual paths untouched.
        let outcomes=execute(&db,p,|_|anyhow::bail!("cancelled"));
        assert_eq!(outcomes[0].status,"skipped");
        for path in [a,b,c,d]{assert!(path.exists());}
    }
    #[test]
    fn native_lol_full_record_outweighs_earlier_unlinked_copy_even_without_current_logs() {
        let (dir,db)=fixture();
        let duplicate=row(&db,dir.path(),1,b"same recording",false,"");
        let account="11111111-2222-3333-4444-555555555555";
        let native=dir.path().join("lolhighlight").join(account).join("record");
        fs::create_dir_all(&native).unwrap();
        let temp=row(&db,&native,2,b"same recording",false,"");
        let original=native.join("record20200215-122011.mp4");
        fs::rename(&temp,&original).unwrap();
        db.execute("UPDATE videos SET path=?1,key=?2,account=?3 WHERE id=2",
            params![original.to_string_lossy(),file_key(&original),account]).unwrap();
        // Native association is read-time only; do not require a persisted mid,
        // a current log, or an official link to protect the actual recording.
        let p=plan(&db).unwrap();
        assert_eq!(p.files,1);
        assert_eq!(p.groups[0].keep.path,original);
        assert_eq!(p.groups[0].remove[0].path,duplicate);
        assert!(!p.groups[0].keep.reason.is_empty());
        assert_eq!(execute(&db,p,|path|{assert_eq!(path,duplicate.as_path());anyhow::bail!("simulation only")})[0].status,"skipped");
        assert!(duplicate.exists()&&original.exists());
    }
    #[test]
    fn changes_after_approval_are_skipped_even_with_same_fingerprint_stamp(){
        let (dir,db)=fixture();
        let a=row(&db,dir.path(),1,b"data",true,"");
        let b=row(&db,dir.path(),2,b"data",false,"");
        let p=plan(&db).unwrap();
        let modified=b.metadata().unwrap().modified().unwrap();
        fs::write(&b,b"dato").unwrap();
        File::options().write(true).open(&b).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
        let outcomes=execute(&db,p,|_|panic!("Changed target must never be recycled"));
        assert_eq!(outcomes[0].status,"skipped");
        assert!(a.exists()&&b.exists());
    }
    #[test]
    fn lost_keeper_skips_every_copy(){
        let (dir,db)=fixture();
        let a=row(&db,dir.path(),1,b"data",true,"");
        let b=row(&db,dir.path(),2,b"data",false,"");
        let c=row(&db,dir.path(),3,b"data",false,"");
        let p=plan(&db).unwrap();
        fs::remove_file(a).unwrap();
        let outcomes=execute(&db,p,|_|panic!("Missing keeper must never allow recycle"));
        assert_eq!(outcomes.len(),2);assert!(outcomes.iter().all(|v|v.status=="skipped"));
        assert!(b.exists()&&c.exists());
    }
    #[test]
    fn archive_relocation_and_abnormal_are_not_auto_deleted(){
        let (dir,db)=fixture();
        let archive=dir.path().join("backup");fs::create_dir(&archive).unwrap();
        row(&db,dir.path(),1,b"data",true,"");
        row(&db,&archive,2,b"data",false,"");
        row(&db,dir.path(),3,b"data",false,"");
        db.execute("INSERT INTO preferences VALUES('archive',?1)",[archive.to_string_lossy()]).unwrap();
        db.execute("UPDATE videos SET issue='缺少 moov' WHERE id=3",[]).unwrap();
        assert_eq!(plan(&db).unwrap().files,0);
        assert!(manual_plan(&db,&[2]).is_err());
        assert!(manual_plan(&db,&[3]).is_ok());
    }
}
