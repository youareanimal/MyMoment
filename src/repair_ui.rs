//! Native dialog boundary for repair. The WebView can supply only library IDs.
use super::{Runtime, clip_covers};
use anyhow::{ensure, Result};
use moment::{moov_repair as repair, output_directory};
use rusqlite::Connection;
use serde::{Deserialize,Serialize};
use serde_json::{json, Value};
use std::{path::{Path,PathBuf},sync::atomic::Ordering};

#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub(super) struct Progress {
    pub stage: &'static str,
    pub received: u64,
    pub total: u64,
    pub current: usize,
    pub count: usize,
    pub name: String,
    pub completed: Vec<ItemResult>,
}
impl Default for Progress {
    fn default()->Self {
        Self {stage:"idle",received:0,total:0,current:0,count:0,name:String::new(),completed:vec![]}
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
struct ItemResult {
    id: i64,
    name: String,
    status: &'static str,
    detail: String,
    #[serde(skip_serializing_if="Option::is_none")]
    result_token: Option<String>,
    #[serde(skip_serializing_if="Option::is_none")]
    output_path: Option<String>,
}
const BATCH_SIZE:usize=500;
fn dispatch_batches<T>(items:&[T],cancel:impl Fn()->bool,mut visit:impl FnMut(usize,&T,bool)){
    for (batch_no,group) in items.chunks(BATCH_SIZE).enumerate(){
        for (offset,item) in group.iter().enumerate(){
            visit(batch_no*BATCH_SIZE+offset,item,cancel());
        }
    }
}
#[derive(Deserialize)]
pub(super) struct Selection {pub id:i64,pub token:String}
pub(super) fn selections(ids:&[i64],value:&str)->Result<Vec<Selection>>{
    let items:Vec<Selection>=serde_json::from_str(value)?;
    ensure!(!ids.is_empty()&&items.len()==ids.len(),"请选择本次已登记的修复结果");
    let mut seen=std::collections::HashSet::new();
    ensure!(items.iter().zip(ids).all(|(item,id)|item.id==*id&&seen.insert(*id)
        &&item.token.len()==64&&item.token.bytes().all(|b|b.is_ascii_hexdigit())),
        "修复结果凭据无效，请重新确认");
    Ok(items)
}
fn leaf(path: &Path)->String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}
fn yes(title:&str, text:&str)->bool {
    rfd::MessageDialog::new().set_title(title).set_description(text)
        .set_buttons(rfd::MessageButtons::YesNo).set_level(rfd::MessageLevel::Warning)
        .show()==rfd::MessageDialogResult::Yes
}
// Batch mode never opens per-file native dialogs. A skipped result can be
// retried individually with the manual reference/location dialog.
fn choose_reference(db:&Connection,id:i64,damaged:&Path,batch:bool,cancel:&dyn Fn()->bool)->Result<repair::RepairReference>{
    let reason=match repair::recommend_auto_cancellable(db,id,damaged,&clip_covers::verify_recovered_frames,cancel){
        Ok(reference)=>return Ok(reference),
        Err(error)=>format!("{error:#}"),
    };
    ensure!(!cancel(),"用户已取消修复预检");
    ensure!(!batch,"需手动参考录像（批量已跳过，可单独重试）：{reason}");
    let mut message=format!("录像：{}\n无法安全自动选取参考录像：{}\n请手动选择同一录制设置、编码、分辨率及帧率的正常 MP4。\n选择“否”将跳过该录像。",damaged.display(),reason);
    loop {
        ensure!(!cancel(),"用户已取消修复预检");
        ensure!(yes("选择参考录像",&message),"{reason}；未手动选择参考录像");
        let mut dialog=rfd::FileDialog::new().set_title("选择同录制参数的正常 MP4 参考录像").add_filter("MP4 视频",&["mp4"]);
        if let Some(parent)=damaged.parent(){dialog=dialog.set_directory(parent);}
        let path=dialog.pick_file().ok_or_else(||anyhow::anyhow!("{reason}；已取消手动选择"))?;
        match repair::RepairReference::manual(damaged,path).and_then(|reference|{
            clip_covers::verify_recovered_frames(&reference.path)?;
            Ok(reference)
        }){
            Ok(reference)=>return Ok(reference),
            Err(error)=>message=format!("无法使用所选参考录像：{error:#}\n是否重新选择？否将跳过该录像。"),
        }
    }
}
fn choose_destination(damaged:&Path,reference:&Path,batch:bool,cancel:&dyn Fn()->bool)->Result<PathBuf>{
    let reason=match repair::default_destination(damaged,reference){
        Ok(directory)=>return Ok(directory),
        Err(error)=>format!("{error:#}"),
    };
    ensure!(!cancel(),"用户已取消修复预检");
    ensure!(!batch,"需手动选择输出目录（批量已跳过，可单独重试）：{reason}");
    let mut message=format!("录像：{}\n无法安全保存在原目录：{}\n请选择其他本地安全文件夹。选择“否”将跳过该录像。",damaged.display(),reason);
    loop {
        ensure!(!cancel(),"用户已取消修复预检");
        ensure!(yes("选择其他保存位置",&message),"{reason}；未选择其他保存位置");
        let path=rfd::FileDialog::new().set_title("选择修复后新录像的安全保存位置").pick_folder()
            .ok_or_else(||anyhow::anyhow!("{reason}；已取消选择保存位置"))?;
        match repair::destination_ready(&path,damaged,reference){
            Ok(())=>return Ok(path),
            Err(error)=>message=format!("所选保存位置不可用：{error:#}\n是否重新选择？否将跳过该录像。"),
        }
    }
}

fn skipped_preflight(id:i64,name:String)->ItemResult{
    ItemResult{id,name,status:"skipped",detail:"用户已取消；未启动修复引擎".into(),result_token:None,output_path:None}
}

pub(super) fn run(rt:&Runtime,db:&Connection,ids:&[i64],batch:bool)->Result<Value> {
    ensure!(!ids.is_empty() && (batch || ids.len()==1),"请选择待修复录像");
    struct Reset<'a>(&'a Runtime);
    impl Drop for Reset<'_> {
        fn drop(&mut self) { if let Ok(mut p)=self.0.repair_progress.lock(){*p=Progress::default();} self.0.repair_cancel.store(false,Ordering::Release); }
    }
    rt.repair_cancel.store(false,Ordering::Release);
    let _reset=Reset(rt);
    let cancel=||rt.repair_cancel.load(Ordering::Acquire);
    let publish=|p:repair::Progress,current:usize,count:usize,name:&str,completed:&Vec<ItemResult>| {
        if let Ok(mut status)=rt.repair_progress.lock() {
            *status=Progress{stage:p.stage,received:p.received,total:p.total,current,count,name:name.into(),completed:completed.clone()};
        }
    };
    let mut seen=std::collections::HashSet::new();
    let unique:Vec<i64>=ids.iter().copied().filter(|id|seen.insert(*id)).collect();
    publish(repair::Progress::new("preflight"),0,unique.len(),"",&vec![]);
    let mut plan=Vec::<(i64,PathBuf,repair::RepairReference,PathBuf)>::new();
    let mut results=Vec::<ItemResult>::new();
    for (index,&id) in unique.iter().enumerate() {
        let name=db.query_row::<String,_,_>("SELECT path FROM videos WHERE id=?1",[id],|r|r.get(0))
            .map(|p|leaf(Path::new(&p))).unwrap_or_else(|_|format!("录像 #{id}"));
        if cancel(){results.push(skipped_preflight(id,name));continue;}
        publish(repair::Progress::new("preflight"),index+1,unique.len(),&name,&results);
        let damaged=match repair::source(db,id) {
            Ok(path)=>path,
            Err(e) if batch=>{results.push(ItemResult{id,name,result_token:None,output_path:None,status:"skipped",detail:e.to_string()});continue;}
            Err(e)=>return Err(e),
        };
        if let Some(output)=repair::already_repaired(db,id) {
            if batch {
                results.push(ItemResult{id,name,result_token:None,output_path:None,status:"skipped",detail:format!("已修复且输出重新校验通过：{}",output.display())});
                continue;
            }
            if !yes("已有修复副本",&format!("已修复且输出仍有效：{}\n仍要尝试再次修复、另存为新文件吗？",output.display())) {
                return Ok(Value::Null);
            }
        }
        if cancel(){results.push(skipped_preflight(id,name));continue;}
        let reference=match choose_reference(db,id,&damaged,batch,&cancel){
            Ok(reference)=>reference,
            Err(error)=>{results.push(ItemResult{id,name,result_token:None,output_path:None,status:"skipped",detail:format!("{error:#}")});continue;}
        };
        if cancel(){results.push(skipped_preflight(id,name));continue;}
        let destination=match choose_destination(&damaged,&reference.path,batch,&cancel){
            Ok(destination)=>destination,
            Err(error)=>{results.push(ItemResult{id,name,result_token:None,output_path:None,status:"skipped",detail:format!("{error:#}")});continue;}
        };
        plan.push((id,damaged,reference,destination));
    }
    if cancel(){
        for (id,damaged,_,_) in plan {results.push(skipped_preflight(id,leaf(&damaged)));}
        return Ok(json!({"message":"已取消修复预检，未启动引擎、未修改原文件","items":results}));
    }
    if plan.is_empty(){
        return Ok(json!({"message":"没有可安全尝试修复的录像","items":results}));
    }

    let engine_status=repair::engine_status(&rt.home,db);
    let install=!engine_status.installed;
    let setup=if engine_status.source=="unverified" {
        "\n已发现本机 untrunc，但其版本或必要 DLL 未匹配已审核构建。不会执行该安装；确认后另从官方 GitHub 下载、校验约 12.5 MiB 可信版本（GPL-2.0）。录像不会上传。\n上游：https://github.com/anthwlock/untrunc"
    } else if install {
        "\n首次使用将从官方 GitHub 下载约 12.5 MiB 的 untrunc（GPL-2.0），校验已固定的 SHA-256，再在应用目录临时解压；缓存后可离线修复。录像不会上传。\n上游：https://github.com/anthwlock/untrunc"
    } else {"\n已找到校验一致的官方修复引擎，本次可离线修复、无需重复下载。录像不会上传。"};
    let references=plan.iter().take(12).map(|(_,s,r,d)|format!("{} ← {}（{}）\n保存：{}",leaf(s),r.path.display(),if r.automatic(){"自动核对"}else{"手动选择"},d.display())).collect::<Vec<_>>().join("\n");
    let summary=format!("将依次尝试修复 {} 条录像，每批最多 500 条，取消将停止所有剩余批次。{} 条不符合条件或需手动选择的录像已跳过，可单独重试。\n默认在各原件目录另存 *_repaired.mp4，重名自动加序号；不可安全写入时使用已选择的备选位置。\n\n参考及输出位置（缺少 moov 无法确认原始全部编码参数）：\n{}{}\n\n只读取原件，使用临时副本，输出新文件且不会覆盖旧文件。修复可能失败、部分恢复或有音画偏差；即使通过结构和多处视频帧抽样解码，也不能保证整段完整。{}",
        plan.len(),results.len(),references,if plan.len()>12 {"\n其余将按相同规则处理"}else{""},setup);
    if cancel()||!yes("确认录像修复（保留原件）",&summary)||cancel() {
        for (id,damaged,_,_) in plan {results.push(skipped_preflight(id,leaf(&damaged)));}
        return Ok(json!({"message":"已取消修复计划，未启动引擎、未修改原文件","items":results}));
    }
    let count=plan.len();
    let update=|p:repair::Progress,current:usize,name:&str,completed:&Vec<ItemResult>| publish(p,current,count,name,completed);
    update(repair::Progress::new("engine"),0,"untrunc",&results);
    // Download/decompress once, then invoke the same verified engine serially.
    let engine=match repair::prepare_engine(&rt.home,db,install,&|p|update(p,0,"untrunc",&results),&cancel) {
        Ok(e)=>e,
        Err(e) if batch=>{
            for (id,damaged,_,_) in plan {results.push(ItemResult{id,name:leaf(&damaged),result_token:None,output_path:None,status:if cancel() {"skipped"}else{"failed"},detail:format!("引擎准备失败或已取消；{e:#}")});}
            return Ok(json!({"message":"修复引擎准备失败，未改动原文件","items":results}));
        }
        Err(e)=>return Err(e),
    };
    dispatch_batches(&plan,&cancel,|index,(id,damaged,reference,destination),cancelled|{
            let name=leaf(damaged);
            if cancelled{results.push(ItemResult{id:*id,name,result_token:None,output_path:None,status:"skipped",detail:"用户已取消批量修复".into()});return;}
            let progress=|p|update(p,index+1,&name,&results);
            let result=repair::repair(db,*id,reference,destination,&engine,&progress,&clip_covers::verify_recovered_frames,&cancel);
            match result {
                Ok(path)=>{
                    let (status,result_token,notice)=match repair::record_repaired(db,*id,&path) {
                        Ok(token)=>("success",Some(token),String::new()),
                        Err(error)=>("exported",None,format!("；未能登记本次修复结果，不能在软件内预览、收录或替换。请按以上路径查看新文件。{error:#}")),
                    };
                    results.push(ItemResult{id:*id,name,status,result_token,output_path:Some(path.to_string_lossy().into_owned()),detail:format!("结构和多处视频帧抽样解码通过，尚需检查完整播放{}",notice)});
                },
                Err(e)=>results.push(ItemResult{id:*id,name,result_token:None,output_path:None,status:if cancel(){"skipped"}else{"failed"},detail:format!("{e:#}")}),
            }
    });
    let good=results.iter().filter(|item|item.status=="success").count();
    let unregistered=results.iter().filter(|item|item.status=="exported").count();
    let failed=results.iter().filter(|item|item.status=="failed").count();
    let skipped=results.iter().filter(|item|item.status=="skipped").count();
    Ok(json!({"message":format!("修复结束：成功登记 {good}，仅导出未登记 {unregistered}，失败 {failed}，跳过 {skipped}；原文件保留"),"items":results}))
}


pub(super) fn replace_selected(db:&Connection,selected:&[Selection])->Result<Value> {
    ensure!(!selected.is_empty(),"请选择已验证成功的修复录像");
    let Some(backup_dir)=rfd::FileDialog::new().set_title("选择独立的坏原件备份目录").pick_folder() else{return Ok(Value::Null)};
    ensure!(output_directory(&backup_dir),"备份目录不安全");
    let summary=format!("即将尝试替换选中的 {} 条原始录像。仅替换当前仍能验证为相同缺 moov 文件、且已有可重新验证的成功修复副本。每个坏原件先按非覆盖方式备份并校验 SHA-256：\n{}\n替换失败会尽力恢复；不会覆盖不明文件。原游戏客户端可能因录像大小改变无法继续认领，MyMoment 只保留明确的修复来源，不伪造官方索引。\n请确认继续。",selected.len(),backup_dir.display());
    if !yes("确认替换原始录像（有风险，请先预览）",&summary){return Ok(Value::Null);}
    let mut items=vec![];
    let mut seen=std::collections::HashSet::new();
    for item in selected.chunks(BATCH_SIZE).flatten() {
        let id=item.id;
        if !seen.insert(id){continue;}
        let name=db.query_row::<String,_,_>("SELECT path FROM videos WHERE id=?1",[id],|r|r.get(0))
            .map(|p|leaf(Path::new(&p))).unwrap_or_else(|_|format!("录像 #{id}"));
        match repair::replace_original(db,id,&item.token,&backup_dir,&clip_covers::verify_recovered_frames){
            Ok(backup)=>items.push(json!({"id":id,"name":name,"status":"success","detail":format!("原路径已验证替换；坏原件独立备份：{}",backup.display()),"replaced":true})),
            Err(e)=>items.push(json!({"id":id,"name":name,"status":"failed","detail":format!("{e:#}")})),
        }
    }
    let n=items.iter().filter(|item|item["replaced"]==true).count();
    Ok(json!({"message":format!("替换结束：{n}/{} 条通过验证，其他未确认替换，详见结果",items.len()),"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn payload_requires_exact_result_identity_and_supports_large_verified_batches(){
        let token="a".repeat(64);
        assert!(selections(&[1],"").is_err());
        assert!(selections(&[1],r#"[{"id":1,"token":""}]"#).is_err());
        let ids:Vec<i64>=(1..=1001).collect();
        let value=json!(ids.iter().map(|id|json!({"id":id,"token":token})).collect::<Vec<_>>()).to_string();
        assert_eq!(selections(&ids,&value).unwrap().len(),1001);
        let mut wrong=ids.clone();wrong[0]=9999;
        assert!(selections(&wrong,&value).is_err());
        assert!(selections(&[1,1],&json!([{"id":1,"token":token},{"id":1,"token":token}]).to_string()).is_err());
    }
    #[test]
    fn batch_preflight_never_prompts_for_reference_or_destination(){
        let db=Connection::open_in_memory().unwrap();
        let unavailable=Path::new("nonexistent.mp4");
        let reference=choose_reference(&db,1,unavailable,true,&||false).unwrap_err();
        assert!(reference.to_string().contains("批量已跳过"));
        let root=tempfile::tempdir().unwrap();
        let protected=root.path().join("ACLOS");
        std::fs::create_dir(&protected).unwrap();
        let destination=choose_destination(&protected.join("bad.mp4"),unavailable,true,&||false).unwrap_err();
        assert!(destination.to_string().contains("批量已跳过"));
        let cancelled=choose_reference(&db,1,unavailable,true,&||true).unwrap_err();
        assert!(cancelled.to_string().contains("取消"));
        assert!(skipped_preflight(1,"test.mp4".into()).result_token.is_none());
    }
    #[test]
    fn cancellation_stops_every_remaining_chunk_in_serial_dispatch(){
        let ids:Vec<usize>=(0..1001).collect();
        let cancelled=std::cell::Cell::new(false);
        let mut completed=vec![];
        let mut skipped=vec![];
        dispatch_batches(&ids,||cancelled.get(),|index,id,skip|{
            assert_eq!(index,*id);
            if skip {skipped.push(*id);}
            else {completed.push(*id);if index==499{cancelled.set(true);}}
        });
        assert_eq!(completed,(0..500).collect::<Vec<_>>());
        assert_eq!(skipped,(500..1001).collect::<Vec<_>>());
    }
}
