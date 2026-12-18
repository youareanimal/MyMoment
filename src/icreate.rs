//! Mainland League of Legends recording adapter. The account container and
//! local event sidecars have independent schemas. Do not read client files.
use crate::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use rusqlite::OptionalExtension;
use serde_json::{json, Value as V};
use std::{collections::BTreeSet, io::Read};
fn list(v: &V) -> impl Iterator<Item = &V> {
    v.as_array().into_iter().flatten()
}
fn text<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}
fn lol_mode(queue: Option<i64>, raw: &str) -> &str {
    match (queue, raw) {
        (Some(2400), _) => "海克斯大乱斗",
        (Some(450), _) => "普通大乱斗",
        (_, "KIWI" | "ARAM_MAYHEM") => "海克斯大乱斗",
        (_, "ARAM") => "普通大乱斗",
        _ => raw,
    }
}

// The Chinese recording index can report the base map name for variants.
// A generic map name or map ID 12 cannot identify the actual ARAM terrain.
fn lol_map<'a>(raw: &'a str, mode: &str) -> &'a str {
    if mode.contains("大乱斗") && matches!(raw, "嚎哭深渊" | "Howling Abyss") { "" }
    else { raw }
}

fn fp(p: &Path) -> Result<String> {
    let m = p.metadata()?;
    ensure!(
        regular(p) && m.len() > 0 && m.len() <= 128 * 1024 * 1024,
        "无效的录像索引"
    );
    Ok(format!("ic2:{}:{}", m.len(), stamp(&m)))
}
fn read(p: &Path, account: &str, sidecar: bool) -> Result<Vec<u8>> {
    fp(p)?;
    let raw = fs::read(p)?;
    let mut bytes = match raw.strip_prefix(b"base64:") {
        Some(content) => STANDARD.decode(content)?,
        None => hex::decode(raw)?,
    };
    let plain = aclos::decode_cache(&mut bytes, account)?;
    if !sidecar {
        return Ok(plain.to_vec());
    }
    let gzip = STANDARD.decode(plain)?;
    let mut out = Vec::new();
    GzDecoder::new(&gzip[..])
        .take(96 * 1024 * 1024 + 1)
        .read_to_end(&mut out)?;
    ensure!(out.len() <= 96 * 1024 * 1024, "事件文件过大");
    Ok(out)
}
fn markers(g: &V, v: &V) -> BTreeSet<(i64, &'static str)> {
    let mut points = BTreeSet::new();
    let Some(player) = g["player_id"].as_i64() else {
        return points;
    };
    let prefix = format!("event_{}_{player}_", text(g, "matches_id"));
    let duration = v["duration"].as_i64().unwrap_or(0);
    for c in list(&v["clips"]) {
        let (Some(start), Some(span)) = (c["start"].as_i64(), c["duration"].as_i64()) else {
            continue;
        };
        if start < 0 || span <= 0 {
            continue;
        }
        for e in list(&c["events"]) {
            let Some(code) = text(e, "key")
                .strip_prefix(&prefix)
                .and_then(|s| s.split('_').next())
            else {
                continue;
            };
            let Some(n) = ["10014001", "10014002", "10014003", "10014004", "10014005"]
                .iter()
                .position(|k| k == &code)
            else {
                continue;
            };
            let name = text(e, "name");
            if !name.is_empty() && name != ["击杀", "双杀", "三杀", "四杀", "五杀"][n] {
                continue;
            }
            let (Some(b), Some(end)) = (e["beginTime"].as_i64(), e["endTime"].as_i64()) else {
                continue;
            };
            let anchors: BTreeSet<_> = list(&e["anchors"])
                .filter(|a| a["prefix"] == 5)
                .filter_map(|a| a["time"].as_i64())
                .collect();
            if anchors.len() != n + 1 {
                continue;
            }
            // iCreate video anchors are already on the video's timeline.
            for (idx, ms) in anchors.into_iter().enumerate() {
                if ms >= b
                    && ms < end
                    && ms >= start
                    && ms < start.saturating_add(span)
                    && ms < duration
                {
                    points.insert((ms, ["kill", "double", "triple", "quadra", "penta"][idx]));
                }
            }
        }
    }
    points
}
fn index_account(db: &mut Connection, p: &Path, account: &str) -> Result<()> {
    let token = fp(p)?;
    let indexed_token = format!("map-mode3:{token}");
    let source = p.to_string_lossy();
    let old: Option<String> = db
        .query_row(
            "SELECT fingerprint FROM scan_state WHERE source=?1",
            [source.as_ref()],
            |r| r.get(0),
        )
        .optional()?;
    if old.as_ref() == Some(&indexed_token) {
        return Ok(());
    }
    let games: Vec<V> = serde_json::from_slice(&read(p, account, false)?)?;
    let id = format!("lol:{account}");
    let tx = db.transaction()?;
    for table in ["official", "matches", "events"] {
        tx.execute(&format!("DELETE FROM {table} WHERE account=?1"), [&id])?;
    }
    // 索引重建会重写 matches 里的通用 meta；清掉历史补丁的完成标记，
    // 让后续 historical 步骤用未变的历史文件把模式/地图重新补回来。
    tx.execute(
        "DELETE FROM scan_state WHERE source LIKE ?1",
        [format!("lol-display:{account}/%")],
    )?;
    for item in &games {
        let g = &item["gameInfo"];
        let mid = text(g, "matches_id");
        let st = &g["stats"];
        ensure!(
            mid.len() == 12 && mid.bytes().all(|b| b.is_ascii_digit()) && st.is_object(),
            "未知对局格式"
        );
        // battle_result=1 also occurs without a winning team. Never mark it as a loss.
        let win = match (st["battle_result"].as_i64(), st["has_won"].as_bool()) {
            (Some(2), Some(true)) => Some(true),
            (Some(3), Some(false)) => Some(false),
            _ => None,
        };
        let time = g["matches_time"]
            .as_i64()
            .filter(|t| (1_000_000_000..4_000_000_000).contains(t))
            .map(|t| t * 1000);
        let mode = lol_mode(g["queue_id"].as_i64(), text(st,"mode_name"));
        let map = lol_map(text(g,"map_name"), mode);
        let meta = json!({"hero":text(st,"heroName"),"heroEn":text(st,"heroEnName"),"mode":mode,"map":map,"won":win,"time":time,
        "kills":st["kills"].as_i64(),"deaths":st["deaths"].as_i64(),"assists":st["assists"].as_i64()});
        tx.execute(
            "INSERT INTO matches VALUES(?1,?2,?3)",
            params![id, mid, meta.to_string()],
        )?;
        for v in item["videos"].as_array().context("无视频字段")? {
            let path = PathBuf::from(text(v, "videoSrc"));
            let parent = path.parent().context("无目录")?;
            let root = parent.parent().context("无账号目录")?;
            ensure!(
                local_path(&path)
                    && root
                        .file_name()
                        .is_some_and(|s| s.eq_ignore_ascii_case(account))
                    && parent
                        .file_name()
                        .is_some_and(|s| s == mid || s.eq_ignore_ascii_case("record"))
                    && path
                        .extension()
                        .is_some_and(|s| s.eq_ignore_ascii_case("mp4")),
                "录像路径不匹配"
            );
            let key = file_key(&path);
            let poster = PathBuf::from(text(v, "videoPoster"));
            let cover = if poster.parent() == Some(parent)
                && poster
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("jpeg"))
            {
                poster.to_string_lossy().into_owned()
            } else {
                String::new()
            };
            let extra = json!({"kind":text(v,"highLightName"),"fps":v["fps"].as_i64(),"sourceDuration":v["duration"].as_i64()});
            tx.execute(
                "INSERT INTO official VALUES(?1,?2,?3,?4,?5,?6,?7,0)",
                params![
                    key,
                    id,
                    mid,
                    root.to_string_lossy(),
                    cover,
                    v["videoSize"].as_i64().context("未知视频大小")?,
                    extra.to_string()
                ],
            )?;
            for (ms, kind) in markers(g, v) {
                tx.execute(
                    "INSERT OR IGNORE INTO events VALUES(?1,?2,?3,?4)",
                    params![key, id, ms, kind],
                )?;
            }
        }
    }
    ensure!(fp(p)? == token, "读取中数据发生变化");
    tx.execute(
        "INSERT OR REPLACE INTO scan_state VALUES (?1,?2,?3)",
        params![source, indexed_token, games.len()],
    )?;
    tx.commit()?;
    Ok(())
}
pub fn account_name(s: &str) -> bool {
    (s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        }))
        || ((5..=20).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()))
}
pub fn refresh(
    db: &mut Connection,
    dir: &Path,
    roots: &mut BTreeMap<String, Source>,
    rep: &mut Report,
) -> Result<()> {
    if safe_directory(dir) {
        for file in dir.read_dir()?.flatten() {
            let p = file.path();
            let name = file.file_name().to_string_lossy().into_owned();
            if !account_name(&name) || !regular(&p) {
                continue;
            }
            if index_account(db, &p, &name).is_err() {
                rep.warnings.push(format!(
                    "英雄联盟账号 …{} 的录像库未能更新，原索引已保留",
                    &name[name.len() - 4..]
                ))
            }
        }
    }
    let mut q = db.prepare("SELECT DISTINCT root FROM official WHERE account LIKE 'lol:%'")?;
    for row in q.query_map([], |r| r.get::<_, String>(0))? {
        let p = PathBuf::from(row?);
        roots.insert(file_key(&p), Source::auto("lol", p));
    }
    Ok(())
}
fn decode_name(s: &str) -> Option<String> {
    let decoded = if s.starts_with('%') {
        String::from_utf8(hex::decode(s.replace('%', "")).ok()?).ok()?
    } else {
        s.to_owned()
    };
    (!decoded.is_empty()
        && decoded.len() < 48
        && decoded.chars().all(|c| c.is_ascii_alphanumeric()))
    .then_some(decoded)
}
#[derive(serde::Deserialize)]
struct EventLine {
    data: String,
}
fn summoner_display(raw: &str) -> Option<String> {
    let decoded;
    let b=raw.as_bytes();
    let name=if b.len()>=3 && b.len()%3==0 && b.chunks_exact(3).all(|c|c[0]==b'%'&&c[1].is_ascii_hexdigit()&&c[2].is_ascii_hexdigit()) {
        decoded=String::from_utf8(hex::decode(raw.replace('%',"")).ok()?).ok()?;
        &decoded
    } else { raw };
    aclos::display_piece(name).map(str::to_owned)
}
fn local_players<'a>(pr: &'a V, account: &'a str) -> impl Iterator<Item = &'a V> {
    list(&pr["astPlayerList"]).filter(move |o| text(o, "szPlayerPuuid").eq_ignore_ascii_case(account))
}
fn history(p: &Path, account: &str, mid: &str, names: &HashMap<String, String>) -> Result<(V, Option<String>)> {
    let records: Vec<EventLine> = serde_json::from_slice(&read(p, account, true)?)?;
    let mut hero = None;
    let mut display = BTreeSet::new();
    let mut team = None;
    let mut winner = None;
    let mut map = "";
    let mut mode = "";
    for row in records {
        if !row.data.contains("astPlayerList") && !row.data.contains("dwWinningTeamID") {
            continue;
        }
        let outer: V = serde_json::from_str(&row.data)?;
        let pr = &outer["params"];
        if let Some(id @ (100 | 200)) = pr["dwWinningTeamID"].as_i64() {
            ensure!(winner.is_none_or(|old| old == id), "结算冲突");
            winner = Some(id)
        }
        if text(pr, "ullGameID") != mid {
            continue;
        }
        for local in local_players(pr, account) {
            if let Some(name)=summoner_display(text(local,"szSummonerName")) { display.insert(name); }
            let Some(champ) = decode_name(text(local, "szHeroName")) else {
                continue;
            };
            ensure!(hero.as_ref().is_none_or(|old| old == &champ), "角色冲突");
            hero = Some(champ);
            team = local["dwTeamID"]
                .as_i64()
                .filter(|t| matches!(t, 100 | 200));
            (map, mode) = match (
                pr["dwMapID"].as_i64().or_else(|| pr["dwMapId"].as_i64()),
                lol_mode(pr["dwQueueId"].as_i64(), text(pr, "szGameMode")),
                pr["bIsRanked"].as_i64(),
            ) {
                (_, "海克斯大乱斗", _) => ("", "海克斯大乱斗"),
                (_, "普通大乱斗", _) => ("", "普通大乱斗"),
                (Some(11), "CLASSIC", Some(1)) => ("召唤师峡谷", "排位模式"),
                (Some(11), "CLASSIC", Some(0)) => ("召唤师峡谷", "匹配模式"),
                _ => ("", ""),
            }
        }
    }
    let code = hero.context("未确认角色")?;
    let cn = names.get(&code).unwrap_or(&code);
    Ok((json!({"hero":cn,"heroEn":code,"map":map,"mode":mode,"won":winner.zip(team).map(|(a,b)|a==b),"historical":true}), if display.len()==1 {display.into_iter().next()} else {None}))
}

fn merge_history_meta(db: &Connection, account: &str, mid: &str, info: &V) -> Result<()> {
    let key = format!("lol:{account}");
    let old: Option<String> = db
        .query_row(
            "SELECT meta FROM matches WHERE account=?1 AND mid=?2",
            params![key, mid],
            |r| r.get(0),
        )
        .optional()?;
    let Some(old) = old else { return Ok(()) };
    let mut meta: V = serde_json::from_str(&old)?;
    let mut changed = false;
    for field in ["mode", "map"] {
        let new = text(info, field).to_owned();
        if !new.is_empty() && text(&meta, field) != new {
            meta[field] = json!(new);
            changed = true;
        }
    }
    if changed {
        db.execute(
            "UPDATE matches SET meta=?1 WHERE account=?2 AND mid=?3",
            params![meta.to_string(), key, mid],
        )?;
    }
    Ok(())
}

pub fn historical(
    db: &Connection,
    items: &BTreeMap<String, discover::Candidate>,
    links: &HashMap<String, bool>,
    rep: &mut Report,
) -> Result<()> {
    let mut names = HashMap::new();
    for m in db
        .prepare("SELECT meta FROM matches WHERE account LIKE 'lol:%'")?
        .query_map([], |r| r.get::<_, String>(0))?
    {
        let v: V = serde_json::from_str(&m?)?;
        if !text(&v, "hero").is_empty() {
            names.insert(text(&v, "heroEn").to_owned(), text(&v, "hero").to_owned());
        }
    }
    // 同一对局可能有多段录像：只要该局有任何一段已关联官方记录，就按
    // 已关联对局处理，不能让先扫到的未关联片段决定整局的回填路径。
    let linked_groups: BTreeSet<(String, String)> = items
        .iter()
        .filter(|(k, _)| links.contains_key(*k))
        .map(|(_, c)| (c.account.clone(), c.mid.clone()))
        .collect();
    let unlinked_groups: BTreeSet<(String, String)> = items
        .iter()
        .filter(|(k, c)| c.game == "lol" && !links.contains_key(*k))
        .map(|(_, c)| (c.account.clone(), c.mid.clone()))
        .collect();
    let mut seen = BTreeSet::new();
    let mut errors = 0;
    for (_, c) in items {
        if c.game != "lol"
            || !account_name(&c.account)
            || c.mid.len() != 12
            || !seen.insert((&c.account, &c.mid))
        {
            continue;
        }
        let p = c.path.with_file_name(format!("e_d_{}", c.mid));
        let Ok(token) = fp(&p) else { continue };
        let token=format!("map-mode3:{token}");
        let linked = linked_groups.contains(&(c.account.clone(), c.mid.clone()));
        let has_unlinked = unlinked_groups.contains(&(c.account.clone(), c.mid.clone()));
        let identity_source=format!("lol-display:{}/{}",c.account,c.mid);
        let linked_done = linked && db.query_row("SELECT EXISTS(SELECT 1 FROM scan_state WHERE source=?1 AND fingerprint=?2)",params![identity_source,token],|r|r.get::<_,bool>(0))?;
        let missing_history = linked && has_unlinked && !db.query_row("SELECT EXISTS(SELECT 1 FROM lol_history WHERE account=?1 AND mid=?2 AND fingerprint=?3)",params![c.account,c.mid,token],|r|r.get::<_,bool>(0))?;
        if linked_done && !missing_history {continue;}
        if !linked && db.query_row("SELECT EXISTS(SELECT 1 FROM lol_history WHERE account=?1 AND mid=?2 AND fingerprint=?3)",params![c.account,c.mid,token],|r|r.get::<_,bool>(0))?{continue}
        match history(&p, &c.account, &c.mid, &names) {
            Ok((info,name)) if fp(&p).ok().is_some_and(|f| format!("map-mode3:{f}")==token) => {
                if let (Some(name),Ok(meta))=(name,p.metadata()){
                    let seen: Option<i64> = db.query_row(
                        "SELECT json_extract(meta,'$.time') FROM matches WHERE account=?1 AND mid=?2",
                        params![format!("lol:{}",c.account),c.mid], |r|r.get(0),
                    ).optional()?.flatten();
                    let seen=seen.filter(|n| *n>0).map(|n|n/1000).unwrap_or_else(||stamp(&meta)/1_000_000_000);
                    aclos::save_display(db,"lol",&c.account,&name,seen,true)?;
                }
                if linked {
                    merge_history_meta(db, &c.account, &c.mid, &info)?;
                    if has_unlinked {
                        db.execute(
                            "INSERT OR REPLACE INTO lol_history VALUES(?1,?2,?3,?4)",
                            params![c.account, c.mid, token, info.to_string()],
                        )?;
                    }
                    db.execute("INSERT OR REPLACE INTO scan_state VALUES(?1,?2,0)",params![identity_source,token])?;
                    continue;
                }
                db.execute(
                    "INSERT OR REPLACE INTO lol_history VALUES(?1,?2,?3,?4)",
                    params![c.account, c.mid, token, info.to_string()],
                )?;
            }
            _ if linked => {
                if fp(&p).ok().is_some_and(|f| format!("map-mode3:{f}")==token) {
                    db.execute("INSERT OR REPLACE INTO scan_state VALUES(?1,?2,0)",params![identity_source,token])?;
                }
            }
            _ => errors += 1,
        }
    }
    if errors > 0 {
        rep.warnings
            .push(format!("{errors} 个历史对局数据未能确认，保留已有记录"))
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_video_kills_in_local_clip() {
        let g = json!({"matches_id":"123456789012","player_id":42});
        let e = json!({"key":"event_123456789012_42_10014002_1_2","name":"双杀","beginTime":2000,"endTime":7500,"anchors":[{"prefix":5,"time":2700},{"prefix":5,"time":5000},{"prefix":34,"time":2500}]});
        let mut v =
            json!({"duration":6000,"clips":[{"start":2000,"duration":5500,"events":[e,e]}]});
        assert_eq!(
            markers(&g, &v),
            BTreeSet::from([(2700, "kill"), (5000, "double")])
        );
        v["duration"] = json!(4500);
        assert_eq!(markers(&g, &v).len(), 1);
        assert!(markers(&json!({"matches_id":"123456789012","player_id":43}), &v).is_empty());
    }
}

#[cfg(test)]
#[test]
fn names_only_use_same_player_record() {
    assert_eq!(summoner_display("%E6%98%B5%E7%A7%B0").as_deref(),Some("\u{6635}\u{79f0}"));
    assert_eq!(summoner_display("Plain123").as_deref(),Some("Plain123"));
    assert_eq!(summoner_display("%FF"),None);
    let pr=json!({"astPlayerList":[
        {"szPlayerPuuid":"other","szSummonerName":"Other"},
        {"szPlayerPuuid":"self","szSummonerName":"Local"},
        {"szSummonerName":"Unmatched"}
    ]});
    assert_eq!(local_players(&pr,"SELF").map(|p| text(p,"szSummonerName")).collect::<Vec<_>>(), vec!["Local"]);
}

#[test]
fn aram_mode_and_map_use_independent_fields() {
    assert_eq!(lol_mode(Some(2400), "大乱斗"), "海克斯大乱斗");
    assert_eq!(lol_mode(Some(450), "大乱斗"), "普通大乱斗");
    assert_eq!(lol_mode(Some(450), "KIWI"), "普通大乱斗");
    assert_eq!(lol_mode(Some(2400), "ARAM"), "海克斯大乱斗");
    assert_eq!(lol_mode(None, "大乱斗"), "大乱斗");
    assert_eq!(lol_map("嚎哭深渊", "海克斯大乱斗"), "");
    assert_eq!(lol_map("屠夫之桥", "普通大乱斗"), "屠夫之桥");
    assert_eq!(lol_map("召唤师峡谷", "排位模式"), "召唤师峡谷");
}

#[test]
fn linked_history_mode_replaces_generic_mode() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE matches(account TEXT, mid TEXT, meta TEXT)").unwrap();
    db.execute(
        "INSERT INTO matches VALUES(?1,?2,?3)",
        params!["lol:acc", "123456789012", r#"{"mode":"大乱斗","map":""}"#],
    )
    .unwrap();
    merge_history_meta(&db, "acc", "123456789012", &json!({"mode":"海克斯大乱斗","map":""})).unwrap();
    let meta: String = db
        .query_row("SELECT meta FROM matches", [], |r| r.get(0))
        .unwrap();
    let v: V = serde_json::from_str(&meta).unwrap();
    assert_eq!(text(&v, "mode"), "海克斯大乱斗");
    assert_eq!(text(&v, "map"), "");
}
