//! Explicit replacement only after a verified, independently saved backup.
use super::*;
use std::os::windows::{ffi::OsStrExt,fs::OpenOptionsExt};
use windows_sys::Win32::Storage::FileSystem::{ReplaceFileW,MoveFileExW,FILE_SHARE_READ,FILE_SHARE_DELETE};

fn wide(path:&Path)->Vec<u16>{path.as_os_str().encode_wide().chain(Some(0)).collect()}
fn hash(path:&Path)->Result<[u8;32]>{
    let mut file=File::open(path)?;let mut digest=Sha256::new();
    let mut buf=vec![0u8;1024*1024];
    loop {let n=file.read(&mut buf)?;if n==0{break;}digest.update(&buf[..n]);}
    Ok(digest.finalize().into())
}
fn replace(target:&Path,new:&Path,old_backup:&Path)->Result<()>{
    let target=wide(target);let new=wide(new);let backup=wide(old_backup);
    ensure!(unsafe{ReplaceFileW(target.as_ptr(),new.as_ptr(),backup.as_ptr(),0,std::ptr::null_mut(),std::ptr::null_mut())}!=0,
        "Windows 无法原子替换：{}",io::Error::last_os_error());
    Ok(())
}
fn restore_missing(rollback:&Path,source:&Path)->Result<()>{
    let rollback=wide(rollback);let source=wide(source);
    ensure!(unsafe{MoveFileExW(rollback.as_ptr(),source.as_ptr(),0)}!=0,
        "Windows 无法恢复缺失原文件：{}",io::Error::last_os_error());
    Ok(())
}
fn backup_exact(source:&Path,dir:&Path,original_hash:&[u8;32])->Result<PathBuf>{
    ensure!(crate::output_directory(dir),"请选择独立的本地备份目录，不能位于受保护游戏或系统目录");
    let stem=source.file_stem().context("原录像文件名无效")?.to_string_lossy();
    let file= tempfile::NamedTempFile::new_in(dir)?;
    let mut out=file.reopen()?;
    cancellable_copy(&mut File::open(source)?,&mut out,&||false)?;
    out.sync_all()?;
    ensure!(&hash(file.path())?==original_hash,"坏原件备份校验失败");
    drop(out);
    let mut file=file;
    for n in 1..=999 {
        let suffix=if n==1{"_damaged".to_owned()}else{format!("_damaged_{n}")};
        // Not a media filename, so normal scanning does not create another broken clip.
        let path=dir.join(format!("{stem}{suffix}.mp4.bak"));
        match file.persist_noclobber(&path){
            Ok(_)=>{ensure!(&hash(&path)?==original_hash,"保存后的坏原件备份校验失败");return Ok(path);}
            Err(e) if e.error.kind()==io::ErrorKind::AlreadyExists=>file=e.file,
            Err(e)=>return Err(e.error.into()),
        }
    }
    bail!("备份目录同名文件过多")
}
fn restore_if_needed(source:&Path,rollback:&Path,failed:&Path,original:&[u8;32],replacement:&[u8;32])->Result<()>{
    if crate::regular(source)&&hash(source).ok().as_ref()==Some(original){return Ok(());}
    ensure!(crate::regular(rollback)&&hash(rollback)?==*original,"回滚文件无法确认");
    if source.symlink_metadata().is_err(){
        restore_missing(rollback,source)?;
    }else{
        ensure!(crate::regular(source)&&hash(source)?==*replacement,"原路径出现未预期的新文件；不覆盖它");
        replace(source,rollback,failed)?;
    }
    ensure!(hash(source)?==*original,"恢复后的原文件校验失败");
    Ok(())
}

pub fn replace_original(db:&Connection,id:i64,backup_dir:&Path,decode:&dyn Fn(&Path)->Result<()>)->Result<PathBuf>{
    let original=source(db,id)?;
    let recovered=already_repaired(db,id).context("当前原始录像的已验证修复副本不存在")?;
    ensure!(original.parent().is_some_and(crate::output_directory),"原录像位于客户端或受保护目录，不能原位替换，请保留另存副本");
    ensure!(crate::output_directory(backup_dir),"备份目录不安全");
    ensure!(crate::identity(&original)?!=crate::identity(&recovered)?,"修复副本不得与损坏原件是同一个文件");
    let new_info=crate::media::probe(&recovered)?;
    ensure!(new_info.duration>0,"修复后录像没有有效时长");
    decode(&recovered)?;
    // Keep writer-excluding handles while reading and during the OS replacement.
    // DELETE sharing is necessary for ReplaceFileW; compare displaced bytes too.
    let original_handle=OpenOptions::new().read(true)
        .share_mode(FILE_SHARE_READ|FILE_SHARE_DELETE).open(&original)?;
    let _output_handle=OpenOptions::new().read(true)
        .share_mode(FILE_SHARE_READ|FILE_SHARE_DELETE).open(&recovered)?;
    let old_hash=hash(&original)?;
    let new_hash=hash(&recovered)?;
    let origin=provenance::origin(db,id)?;
    let old_stamp=original.metadata()?.modified()?;
    let key:String=db.query_row("SELECT key FROM videos WHERE id=?1",[id],|r|r.get(0))?;
    let backup=backup_exact(&original,backup_dir,&old_hash)?;
    let parent=original.parent().context("录像原目录无效")?;
    // Same volume, fresh temporary directory and completely verified replacement.
    let job=tempfile::Builder::new().prefix(".mymoment-replace-").tempdir_in(parent)?;
    let replacement=job.path().join("replacement.mp4");
    let rollback=job.path().join("original.mp4.bak");
    let failed=job.path().join("failed-new.mp4.bak");
    copy_input(&recovered,&replacement,&||false)?;
    File::options().write(true).open(&replacement)?.set_modified(old_stamp)?;
    ensure!(hash(&replacement)?==new_hash,"替换临时副本校验失败");
    decode(&replacement)?;
    ensure!(source(db,id)?==original && hash(&original)?==old_hash
        && already_repaired(db,id).as_ref()==Some(&recovered),"录像在替换前发生变化，已取消");
    // Verify the rollback copy from the filesystem BEFORE publishing index data.
    let result=(||->Result<()>{
        replace(&original,&replacement,&rollback)?;
        ensure!(crate::regular(&rollback)&&hash(&rollback)?==old_hash,"Windows 替换的原件与已确认原件不符");
        ensure!(crate::regular(&original)&&hash(&original)?==new_hash,"替换结果字节校验失败");
        let info=crate::media::probe(&original)?;
        decode(&original)?;
        ensure!(info.width==new_info.width&&info.height==new_info.height&&info.duration==new_info.duration,"替换结果媒体属性不符");
        let m=original.metadata()?;
        let tx=db.unchecked_transaction()?;
        // Keep the exact row id, tags, collection, favorite. Do not change any
        // official game index or claim an exact official size match.
        let changed=tx.execute("UPDATE videos SET size=?2,stamp=?3,identity=?4,duration=?5,width=?6,height=?7,issue='',digest=NULL,cover='' WHERE id=?1 AND key=?8",
            rusqlite::params![id,m.len() as i64,crate::stamp(&m),crate::identity(&original)?,info.duration,info.width,info.height,key])?;
        ensure!(changed==1,"原始录像记录已变化");
        provenance::register_artifact(&tx,&origin,&key,&original,true)?;
        tx.commit()?;
        Ok(())
    })();
    drop(original_handle);
    if let Err(error)=result{
        if let Err(rollback_error)=restore_if_needed(&original,&rollback,&failed,&old_hash,&new_hash){
            // Never discard an independent backup or rollback evidence when a
            // filesystem error prevents safe restoration.
            let retained=job.keep();
            bail!("替换失败，无法自动确认原路径恢复：{error:#}；{rollback_error:#}。坏原件已另存 {}；回滚现场保留 {}，请勿覆盖",backup.display(),retained.display());
        }
        bail!("替换失败，已确认恢复坏原件：{error:#}；独立备份 {}",backup.display());
    }
    Ok(backup)
}
