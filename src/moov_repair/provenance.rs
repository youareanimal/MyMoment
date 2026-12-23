use super::*;
use serde_json::{json,Value};
use std::collections::BTreeMap;

// Deliberately allow only descriptive, original-index fields. Never copy an
// old path/size/duration/issue, which would falsely bind a repaired byte stream.
const ALLOWED:&[&str]=&["hero","heroEn","skinId","skinName","map","mode","time","start","end","gameStartTime","gameEndTime","won","kills","deaths","assists","forScore","againstScore","award"];
#[derive(Clone)]
pub(super) struct Origin {pub game:String,pub account:String,pub mid:String,pub kind:String,meta:Value,official:bool}
pub(super) fn origin(db:&Connection,id:i64)->Result<Origin>{
    let (game,mut account,mut mid,kind,official_account,official_mid,extra,meta,award):(String,String,String,String,String,String,String,String,String)=db.query_row(
        "SELECT v.game,coalesce(v.account,''),coalesce(v.mid,''),coalesce(v.kind,''),coalesce(o.account,''),coalesce(o.mid,''),coalesce(o.extra,'{}'),coalesce(m.meta,'{}'),coalesce(s.award,'')
        FROM videos v LEFT JOIN official o ON v.key=o.key AND v.size=o.size
        LEFT JOIN matches m ON m.account=o.account AND m.mid=o.mid
        LEFT JOIN snapshots s ON s.account=o.account AND s.mid=o.mid WHERE v.id=?1",[id],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?))
    )?;
    let normalized=if game=="lol"{official_account.strip_prefix("lol:").unwrap_or(&official_account)}else{&official_account};
    let trusted=!official_mid.is_empty()&&!normalized.is_empty()&&
        (account.is_empty()||account.eq_ignore_ascii_case(normalized))&&
        (mid.is_empty()||mid.eq_ignore_ascii_case(&official_mid));
    let mut values=serde_json::Map::new();
    if trusted {
        if account.is_empty(){account=normalized.to_owned();}
        mid=official_mid;
        for raw in [extra,meta] {
            if let Ok(Value::Object(fields))=serde_json::from_str::<Value>(&raw){
                for (k,v) in fields {if ALLOWED.contains(&k.as_str()){values.insert(k,v);}}
            }
        }
        if !award.is_empty(){values.insert("award".into(),json!(award));}
    }
    Ok(Origin{game,account,mid,kind,meta:Value::Object(values),official:trusted})
}

fn imported_in_existing_root(db:&Connection,game:&str,path:&Path)->Result<bool>{
    let key=crate::file_key(path);
    let mut q=db.prepare("SELECT path FROM sources WHERE game=?1")?;
    let roots=q.query_map([game],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(roots.iter().any(|root|key.starts_with(&format!("{}\\",crate::file_key(Path::new(root)).trim_end_matches('\\')))))
}
pub(super) fn register_artifact(db:&Connection,origin:&Origin,key:&str,path:&Path,import:bool)->Result<()> {
    mp4(path)?;let metadata=path.metadata()?;
    db.execute("INSERT OR REPLACE INTO moov_repair_artifacts(key,path,game,account,mid,kind,size,stamp,identity,meta,official,imported)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        rusqlite::params![key,path.to_string_lossy(),origin.game,origin.account,origin.mid,origin.kind,
            metadata.len() as i64,crate::stamp(&metadata),crate::identity(path)?,origin.meta.to_string(),origin.official,import])?;
    Ok(())
}
pub(super) fn record_export(db:&Connection,id:i64,path:&Path)->Result<()> {
    let origin=origin(db,id)?;
    let import=imported_in_existing_root(db,&origin.game,path)?;
    register_artifact(db,&origin,&crate::file_key(path),path,import)
}
pub fn import_recovered(db:&Connection,id:i64)->Result<PathBuf>{
    source(db,id)?;
    let output=already_repaired(db,id).context("未找到当前原始录像对应的有效修复副本")?;
    let origin=origin(db,id)?;
    register_artifact(db,&origin,&crate::file_key(&output),&output,true)?;
    Ok(output)
}
pub(crate) fn collect_imports(db:&Connection,items:&mut BTreeMap<String,crate::discover::Candidate>)->Result<()>{
    let mut q=db.prepare("SELECT key,path,game,account,mid,kind,size,stamp,identity FROM moov_repair_artifacts WHERE imported")?;
    let rows=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?,r.get::<_,i64>(6)?,r.get::<_,i64>(7)?,r.get::<_,String>(8)?)))?;
    for row in rows {
        let (key,path,game,account,mid,kind,len,stamp,identity)=row?;
        if items.contains_key(&key){continue;}
        let path=PathBuf::from(path);
        if !matches!(game.as_str(),"lol"|"val")||mp4(&path).is_err(){continue;}
        let Ok(meta)=path.metadata()else{continue;};
        if meta.len() as i64!=len||crate::stamp(&meta)!=stamp||crate::identity(&path).ok().as_deref()!=Some(identity.as_str()){continue;}
        let source=path.parent().unwrap_or(&path).to_string_lossy().into_owned();
        items.insert(key,crate::discover::Candidate{path,source,game,account,mid,kind,cover:String::new()});
    }
    Ok(())
}
pub(crate) fn project(item:&mut Value,game:&str,account:&str,mid:&str,kind:&str,meta:&str,official:bool){
    if item["linked"]==true||item["game"]!=game {return;}
    if !account.is_empty(){item["account"]=json!(account);}
    if !kind.is_empty(){item["kind"]=json!(kind);}
    if official{
        item["match"]=json!(mid);
        item["historical"]=json!(true);
        if let Ok(Value::Object(fields))=serde_json::from_str::<Value>(meta){
            for (key,value) in fields {if ALLOWED.contains(&key.as_str()){item[key.as_str()]=value;}}
        }
        item["repairProvenance"]=json!("修复录像 · 原始官方索引");
    }else{
        item["repairProvenance"]=json!("修复录像 · 仅文件");
    }
}
