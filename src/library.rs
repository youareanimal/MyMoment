use crate::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom};
/// Keep custom exports and archive copies out of known client and launcher trees.
pub fn output_directory(p: &Path) -> bool {
    safe_directory(p)
        && !p.ancestors().any(|a| {
            let name = a
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            matches!(
                name.as_str(),
                "aclos"
                    | "icreate-pc-lol"
                    | "icreate-sdk"
                    | "wegame"
                    | "riot games"
                    | "riot client"
                    | "leagueclient"
                    | "tcls"
                    | "anticheatexpert"
                    | "tenprotect"
                    | "icreate"
                    | "valorant"
                    | "league of legends"
                    | "windows"
            ) || name.starts_with("英雄联盟(")
                || name.starts_with("无畏契约(")
                || a.join("TCLS").is_dir()
        })
}
pub fn add_source(db: &Connection, game: &str, path: &Path) -> Result<()> {
    ensure!(
        matches!(game, "lol" | "val") && safe_directory(path) && path.parent().is_some(),
        "请选择本地普通录像文件夹"
    );
    let changed=db.execute("INSERT INTO sources VALUES(?1,?2,1) ON CONFLICT(path) DO UPDATE SET manual=1 WHERE game=excluded.game",params![path.to_string_lossy(),game])?;
    ensure!(changed == 1, "该目录已由另一款游戏使用");
    Ok(())
}
pub fn verified(db: &Connection, id: i64) -> Result<PathBuf> {
    let (p, len, mt, fid): (String, i64, i64, String) = db.query_row(
        "SELECT path,size,stamp,identity FROM videos WHERE id=?1 AND online AND NOT hidden",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let p = PathBuf::from(p);
    ensure!(
        local_path(&p)
            && p.parent().is_some_and(safe_directory)
            && regular(&p)
            && p.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("mp4") || e.eq_ignore_ascii_case("webm")),
        "路径无效或文件已移走"
    );
    let m = p.metadata()?;
    ensure!(
        m.len() as i64 == len && stamp(&m) == mt && identity(&p)? == fid,
        "文件已变化，请刷新录像库"
    );
    Ok(p)
}
fn sample(p: &Path) -> Result<[u8; 32]> {
    let mut f = File::open(p)?;
    let n = f.metadata()?.len();
    let mut sha = Sha256::new();
    let mut buf = vec![0; 65536.min(n as usize)];
    for at in [0, (n / 2).saturating_sub(32768), n.saturating_sub(65536)] {
        f.seek(SeekFrom::Start(at))?;
        f.read_exact(&mut buf)?;
        sha.update(&buf);
    }
    Ok(sha.finalize().into())
}
pub fn find_duplicates(db: &mut Connection) -> Result<Value> {
    let rows:Vec<(i64,Option<String>)>=db.prepare("SELECT id,digest FROM videos WHERE online AND NOT hidden AND size IN (SELECT size FROM videos WHERE online AND NOT hidden GROUP BY size HAVING count(*)>1)")?.query_map([],|r|Ok((r.get(0)?,r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for (id, hash) in rows {
        let p = verified(db, id)?;
        groups.entry(sample(&p)?).or_default().push((id, p, hash));
    }
    let mut hashes = vec![];
    for group in groups.values().filter(|g| g.len() > 1) {
        for (id, p, old) in group {
            if old.is_some() {
                continue;
            }
            let mut f = File::open(p)?;
            let mut digest = Sha256::new();
            std::io::copy(&mut f, &mut digest)?;
            verified(db, *id)?;
            hashes.push((*id, hex::encode(digest.finalize())));
        }
    }
    let tx = db.transaction()?;
    for (id, digest) in hashes {
        tx.execute(
            "UPDATE videos SET digest=?2 WHERE id=?1",
            params![id, digest],
        )?;
    }
    tx.commit()?;
    Ok(db.query_row("SELECT count(*),coalesce(sum(n),0),coalesce(sum((n-1)*size),0) FROM (SELECT count(*) n,size FROM videos WHERE online AND NOT hidden AND digest IS NOT NULL GROUP BY digest,size HAVING count(*)>1)",[],|r|Ok(json!({"groups":r.get::<_,i64>(0)?,"files":r.get::<_,i64>(1)?,"bytes":r.get::<_,i64>(2)?})))?)
}

pub(crate) fn transient_offline_ids(db: &Connection) -> Result<std::collections::HashSet<i64>> {
    let mut stmt = db.prepare("SELECT v.id,v.path,v.game FROM videos v
        WHERE v.game IN ('val','lol') AND NOT v.online AND NOT v.hidden AND NOT v.favorite
        AND COALESCE(v.collection,'')=''
        AND NOT EXISTS(SELECT 1 FROM video_tags t WHERE t.video=v.id)
        AND NOT EXISTS(SELECT 1 FROM official o WHERE o.key=v.key)")?;
    let mut ignored = std::collections::HashSet::new();
    for row in stmt.query_map([], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))? {
        let (id,path,game) = row?;
        let path = Path::new(&path);
        if crate::native_continuous_record(&game,path)
            && path.parent().is_some_and(safe_directory)
            && matches!(std::fs::symlink_metadata(path), Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        { ignored.insert(id); }
    }
    Ok(ignored)
}

// Keep metadata-only diagnostics in the index for conservative evidence recovery,
// but do not make a valid media file unplayable just because the game mode,
// hero, or map is unavailable. Account/match conflicts remain quarantined.
pub(crate) const NON_MEDIA_ISSUE_SQL: &str = "v.duration>0 AND v.width>0 AND v.height>0 AND v.issue IN ('靶场','自定义游戏','无法识别名字','对局信息不完整')";

fn project_media_issue(item: &mut Value) {
    if ["duration", "w", "h"].iter().any(|key| item[*key].as_i64().unwrap_or(0) <= 0) {
        return;
    }
    match item["issue"].as_str() {
        Some("自定义游戏" | "靶场") => item["issue"] = json!(""),
        Some(label @ ("无法识别名字" | "对局信息不完整")) => {
            let diagnostic = label.to_owned();
            item["metadataIssue"] = json!(diagnostic);
            item["issue"] = json!("");
        }
        _ => {}
    }
    // The legacy index can still contain the raw English custom mode.
    if item["mode"].as_str().is_some_and(|mode| matches!(mode.trim().to_ascii_lowercase().as_str(),
        "customgame" | "custom game" | "custom_game")) {
        item["mode"] = json!("自定义游戏");
    }
}

pub fn list_library(db: &Connection) -> Result<Value> {
    let transient = transient_offline_ids(db)?;
    let sessions = crate::lol_recovery::read_sessions(db)?;
    let recovery = crate::lol_recovery::Recovery::new(&sessions);
    let mut stmt=db.prepare("SELECT v.id,v.game,v.account,v.mid,v.kind,v.path,v.size,v.stamp/1000000,v.duration,v.width,v.height,v.issue,v.online,v.hidden,v.favorite,v.collection,v.digest,
 o.mid,o.extra,m.meta,s.award,(SELECT json_group_array(tag) FROM video_tags WHERE video=v.id),a.alias,h.meta,i.display_name,hm.meta,v.key,v.source,
 coalesce(src.game='lol' AND NOT src.manual,0),EXISTS(SELECT 1 FROM official existing WHERE existing.key=v.key),
 o.account,lm.meta,ev.mid,ev.meta,ev.sources,rp.game,rp.account,rp.mid,rp.kind,rp.meta,rp.official
 FROM videos v LEFT JOIN official o ON v.key=o.key AND v.size=o.size AND NOT EXISTS(SELECT 1 FROM moov_repair_artifacts a WHERE a.key=v.key AND a.size=v.size AND a.stamp=v.stamp AND a.identity=v.identity)
 LEFT JOIN moov_repair_artifacts rp ON rp.key=v.key AND rp.size=v.size AND rp.stamp=v.stamp AND rp.identity=v.identity
 LEFT JOIN val_evidence_view ev ON v.game='val' AND ev.video=v.id AND ev.key=v.key
    AND ev.size=v.size AND ev.stamp=v.stamp AND ev.identity=v.identity AND v.online AND NOT v.hidden
 LEFT JOIN matches m ON m.account=o.account AND m.mid=o.mid
 LEFT JOIN snapshots s ON s.account=o.account AND s.mid=o.mid
 LEFT JOIN accounts a ON a.game=v.game AND a.account=v.account
 LEFT JOIN sources src ON src.path=v.source
 LEFT JOIN matches lm ON v.game='lol' AND lm.account=('lol:' || v.account) AND lm.mid=v.mid
 LEFT JOIN account_identities i ON i.game=v.game AND i.account=v.account
 LEFT JOIN lol_history h ON v.game='lol' AND h.account=v.account AND h.mid=v.mid
 LEFT JOIN matches hm ON v.game='lol' AND o.key IS NULL AND h.account IS NOT NULL
    AND length(v.mid)=12 AND v.mid NOT GLOB '*[^0-9]*'
    AND hm.account=('lol:' || v.account) AND hm.mid=v.mid
    AND NOT EXISTS(SELECT 1 FROM official existing WHERE existing.key=v.key)
 ORDER BY v.stamp DESC")?;
    let mut legacy_aliases = None;
    let mut out = vec![];
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let text = |i| r.get::<_, Option<String>>(i).map(|x| x.unwrap_or_default());
        let n = |i| r.get::<_, i64>(i);
        if transient.contains(&n(0)?) { continue; }
        let mut item = json!({"id":n(0)?,"game":text(1)?,"account":text(2)?,"match":text(3)?,"kind":text(4)?,"path":text(5)?,"size":n(6)?,"mtime":n(7)?,"duration":n(8)?,"w":n(9)?,"h":n(10)?,"issue":text(11)?,"online":n(12)?==1,"hidden":n(13)?==1,"star":n(14)?==1,"collection":text(15)?,"hash":text(16)?,"linked":!text(17)?.is_empty(),"award":text(20)?,"tags":serde_json::from_str::<Value>(&text(21)?)?,"alias":text(22)?,"displayName":text(24)?});
        if item["linked"] == true {
            item["match"] = json!(text(17)?);
            for i in [18, 19] {
                let raw=text(i)?;
                // The exact VAL recording row can outlive its match details.
                // An absent payload does not invalidate the separate file link.
                if item["game"]=="val" && raw.trim().is_empty(){continue}
                let val: Value = serde_json::from_str(&raw)?;
                if let Some(vals) = val.as_object() {
                    item.as_object_mut().unwrap().extend(vals.clone());
                }
            }
        }
        if item["game"] == "val" {
            if let Some(mid) = r.get::<_,Option<String>>(32)? {
                crate::val_evidence::merge(&mut item,mid,text(33)?,text(34)?);
            }
        }
        if item["linked"] != true && !text(23)?.is_empty() {
            let data: Value = serde_json::from_str(&text(23)?)?;
            if let Some(values) = data.as_object() {
                item.as_object_mut().unwrap().extend(values.clone());
            }
            // Read-only: the existing local history confirms this account and
            // exact match ID, but only path+size can link a recording officially.
            if data["historical"] == true {
                if let Some([kills, deaths, assists]) = r.get::<_, Option<String>>(25)?
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .as_ref().and_then(crate::icreate::verified_kda)
                {
                    let key = text(26)?;
                    if !crate::icreate::key_has_alias_spelling(&key) {
                        // Only consult legacy aliases for an otherwise eligible
                        // fallback, and do it at most once for the whole list.
                        if legacy_aliases.is_none() {
                            legacy_aliases = Some(crate::icreate::legacy_official_aliases(db)?);
                        }
                        if !legacy_aliases.as_ref().is_some_and(|keys| keys.contains(&key)) {
                            item["kills"] = json!(kills);
                            item["deaths"] = json!(deaths);
                            item["assists"] = json!(assists);
                        }
                    }
                }
            }
        }
        if let Some(game)=r.get::<_,Option<String>>(35)? {
            crate::moov_repair::project(&mut item,&game,&text(36)?,&text(37)?,&text(38)?,&text(39)?,n(40)?==1);
        }
        if item["game"] == "val" {
            // The mode's draft slot is not an agent. Preserve a real name (including
            // one supplied by independent match evidence), but do not request artwork
            // for or display the placeholder; keep the original match metadata intact.
            for field in ["hero", "heroEn"] {
                if item[field].as_str().is_some_and(|v| v.trim().eq_ignore_ascii_case("AbilityDraftAgent")) {
                    item.as_object_mut().unwrap().remove(field);
                }
            }
        }
        if item["game"] == "lol" && item["mode"].as_str().is_some_and(|m| m.contains("大乱斗")) && matches!(item["map"].as_str(), Some("嚎哭深渊" | "Howling Abyss")) {
            // Sources can disappear; do not keep showing the old inferred ARAM map.
            item["map"] = json!("");
        }
        if item["game"] == "lol" && !sessions.is_empty() {
            let (path, source, key) = (text(5)?, text(27)?, text(26)?);
            let direct = r.get::<_,Option<String>>(30)?;
            let meta = r.get::<_,Option<String>>(31)?;
            let origin = crate::lol_recovery::Origin { path:Path::new(&path), source:Path::new(&source), key:&key,
                auto:n(28)?==1, occupied:n(29)?==1, direct_account:direct.as_deref() };
            recovery.project(db, &mut item, &origin, meta.as_deref(), &mut legacy_aliases)?;
        }
        out.push(item);
    }
    drop(rows);
    crate::lol_pairing::associate(db, &mut out, &sessions)?;
    for item in &mut out {
        project_media_issue(item);
    }
    for item in out.iter_mut().filter(|v| v["game"] == "lol") {
            if let Some(id) = item["skinId"]
                .as_i64()
                .filter(|id| crate::lol_skins::accepted_skin_id(*id))
            {
                // Only the predefined same-origin artwork route is exposed. The
                // native cache maps chroma IDs to their verified parent splash.
                item["skinBanner"] = json!(format!(
                    "http://moment.localhost/art/lol-skin-{id}?v=0"
                ));
            }
    }
    let mut q = db.prepare("SELECT path,game,manual FROM sources ORDER BY manual DESC,path")?;
    let src=q.query_map([],|r|{let p=r.get::<_,String>(0)?;Ok(json!({"path":p,"game":r.get::<_,String>(1)?,"manual":r.get::<_,bool>(2)?,"online":safe_directory(Path::new(&p))}))})?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut prefs = serde_json::Map::new();
    for r in db
        .prepare("SELECT key,value FROM preferences")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
    {
        let (k, v) = r?;
        prefs.insert(k, json!(v));
    }
    let collections = db
        .prepare("SELECT name FROM collections ORDER BY name")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(
        json!({"collections":collections,"items":out,"sources":src,"prefs":prefs,
 "settings":[], "moves":relocate::list(db)?}),
    )
}
pub fn markers(db: &Connection, id: i64) -> Result<Value> {
    let mut q = db.prepare(
        "SELECT ms,e.kind FROM events e JOIN videos v ON v.key=e.key
         JOIN official o ON o.key=e.key AND o.size=v.size AND o.account=e.account
         WHERE v.id=?1 AND v.online AND NOT v.hidden AND ms<v.duration ORDER BY ms",
    )?;
    let markers = q
        .query_map([id], |r| {
            Ok(json!({"ms":r.get::<_,i64>(0)?,"type":r.get::<_,String>(1)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(markers))
}
pub fn edit(db: &mut Connection, ids: &[i64], op: &str, val: &str) -> Result<()> {
    let val = val.trim();
    ensure!(
        val.chars().count() <= 60 && !val.chars().any(char::is_control),
        "名称过长或含有控制字符"
    );
    let tx = db.transaction()?;
    if op == "createCollection" {
        ensure!(!val.is_empty(), "请输入名称");
        tx.execute("INSERT OR IGNORE INTO collections VALUES(?1)", [val])?;
    } else if op == "removeCollection" {
        tx.execute("UPDATE videos SET collection='' WHERE collection=?1", [val])?;
        tx.execute("DELETE FROM collections WHERE name=?1", [val])?;
    }
    for id in ids {
        match op {
            "tag" | "untag" => {
                ensure!(!val.is_empty(), "请输入标签");
                if op == "tag" {
                    tx.execute("INSERT OR IGNORE INTO tags VALUES(?1)", [val])?;
                    tx.execute(
                        "INSERT OR IGNORE INTO video_tags VALUES(?1,?2)",
                        params![id, val],
                    )?;
                } else {
                    tx.execute(
                        "DELETE FROM video_tags WHERE video=?1 AND tag=?2",
                        params![id, val],
                    )?;
                }
            }
            "collection" => {
                if !val.is_empty() {
                    tx.execute("INSERT OR IGNORE INTO collections VALUES(?1)", [val])?;
                }
                tx.execute(
                    "UPDATE videos SET collection=?1 WHERE id=?2",
                    params![val, id],
                )?;
            }
            "star" | "unstar" => {
                tx.execute(
                    "UPDATE videos SET favorite=?1 WHERE id=?2",
                    params![op == "star", id],
                )?;
            }
            "hide" | "restore" => {
                tx.execute(
                    "UPDATE videos SET hidden=?1 WHERE id=?2",
                    params![op == "hide", id],
                )?;
            }
            "alias" => {
                tx.execute("UPDATE accounts SET alias=?1 WHERE (game,account)=(SELECT game,account FROM videos WHERE id=?2)",params![val,id])?;
            }
            _ => anyhow::bail!("未知操作"),
        }
    }
    tx.commit()?;
    Ok(())
}
pub fn copy_batch(db: &Connection, ids: &[i64], folder: &Path, archive: bool) -> Result<usize> {
    ensure!(
        output_directory(folder),
        "请使用游戏、客户端与配置目录以外的本地文件夹"
    );
    let mut done = 0;
    for &id in ids {
        let p = verified(db, id)?;
        let mut dest = folder.to_owned();
        if archive {
            let (game, time): (String, i64) = db.query_row(
                "SELECT game,stamp/1000000 FROM videos WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            ensure!(matches!(game.as_str(), "lol" | "val"), "游戏不匹配");
            let date = chrono::DateTime::from_timestamp_millis(time)
                .context("时间异常")?
                .with_timezone(&chrono::Local);
            for component in [game, date.format("%Y-%m").to_string()] {
                dest.push(component);
                if !dest.exists() {
                    fs::create_dir(&dest)?;
                }
                ensure!(safe_directory(&dest), "归档目录不可用");
            }
        }
        let target = dest.join(p.file_name().context("文件名称为空")?);
        let mut input = File::open(&p)?;
        let mut output = File::create_new(&target)
            .with_context(|| format!("已完成 {done} 个，文件已存在或无法写入，不覆盖"))?;
        let result = (|| -> Result<()> {
            let copied = std::io::copy(&mut input, &mut output)?;
            output.sync_all()?;
            ensure!(copied == p.metadata()?.len(), "复制未完成");
            verified(db, id)?;
            Ok(())
        })();
        drop(output);
        if let Err(e) = result {
            let _ = fs::remove_file(&target);
            return Err(e).context(format!("已完成 {done} 个，复制中断"));
        }
        done += 1;
    }
    Ok(done)
}
