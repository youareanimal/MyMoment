//! Strict allow-list. This module never opens a launcher configuration or writes a setting.
//! Only recording logs are inspected. No raw log lines leave this function.
use crate::*;
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use serde::Deserialize;
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
fn number(v: &V) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| *n < 1_000_000)
}
fn snapshot(line: &str, when: &str) -> Option<V> {
    if !line.contains("\"RecordingQuality\"") {
        return None;
    }
    let json = &line[line.find('{')?..];
    let mut parser = serde_json::Deserializer::from_str(json);
    let data = V::deserialize(&mut parser).ok()?;
    let q = &data["RecordingQuality"];
    let path = Path::new(data["saveDir"].as_str()?);
    if !local_path(path) || !q.is_object() {
        return None;
    }
    let label = q["desc"]
        .as_str()
        .filter(|s| s.chars().count() <= 16 && !s.chars().any(char::is_control));
    Some(
        json!({"when":when,"folder":path.to_string_lossy(),"enabled":data["enableRecord"].as_bool()?,
 "quality":label,"width":number(&q["width"])?,"height":number(&q["height"])?,"fps":number(&q["fps"])?,
 "bitrate":number(&q["bitrate"]),"event":data["recordGameEvent"].as_bool(),"limit":data["limitStorage"].as_bool(),
 "cap":number(&data["limitStorageGB"]),"whole":data["recordAllGameTime"].as_bool()}),
    )
}
fn log_input(path: &Path) -> Option<Vec<u8>> {
    const LIMIT: u64 = 24 * 1024 * 1024;
    if !path.parent().is_some_and(safe_directory) || !regular(path) || path.metadata().ok()?.len() > LIMIT {
        return None;
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= LIMIT).then_some(bytes)
}

fn log_lines(input: &[u8]) -> impl Iterator<Item = (&str, &str)> {
    input.rsplit(|ch| *ch == b'\n').filter_map(|bytes| {
        if bytes.len() > 262144 { return None; }
        let line = std::str::from_utf8(bytes).ok()?;
        let (ts, _) = line.strip_prefix('[')?.split_once(']')?;
        if ts.is_empty() || ts.len() > 25 || !ts.chars().all(|c| c.is_ascii_digit() || " :.-".contains(c)) {
            return None;
        }
        Some((line, ts))
    })
}

fn lol_by_account(folder: &Path, accounts: &[String]) -> HashMap<String, V> {
    let mut pending: Vec<_> = accounts.iter().filter(|id| icreate::account_name(id)).map(|id| {
        let hash=hex::encode(Sha256::digest(format!("10014{id}")));
        let half=&hash.as_bytes()[..16];
        let codec=cbc::Decryptor::<aes::Aes128>::new_from_slices(half,half).expect("fixed AES key length");
        (id,codec)
    }).collect();
    let mut found = HashMap::new();
    for file in ["main.log","main.old.log"] {
        if pending.is_empty() {break;}
        let Some(input)=log_input(&folder.join(file)) else {continue};
        for (line,when) in log_lines(&input) {
            if pending.is_empty() {break;}
            let Some(chunk)=line.split_ascii_whitespace().last() else {continue};
            if chunk.len()<256 || chunk.len()%32!=0 {continue;}
            let Ok(cipher)=hex::decode(chunk) else {continue};
            pending.retain(|(id,codec)| {
                let mut copy=cipher.clone();
                let data=codec.clone().decrypt_padded_mut::<Pkcs7>(&mut copy).ok()
                    .and_then(|raw| std::str::from_utf8(raw).ok())
                    .and_then(|plain| snapshot(plain,when));
                if let Some(data)=data {
                    found.insert((*id).clone(),data);
                    false
                } else {true}
            });
        }
    }
    found
}

fn val_unattributed(folder: &Path) -> Option<V> {
    ["highlight.log","highlight.old.log"].into_iter().find_map(|file| {
        let input=log_input(&folder.join(file))?;
        let result=log_lines(&input).find_map(|(line,when)| snapshot(line,when));
        result
    })
}

fn account_label(account: &str, alias: &str, display: &str) -> String {
    if !alias.trim().is_empty() {return alias.to_owned();}
    if !display.trim().is_empty() {return display.to_owned();}
    let suffix: String=account.chars().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
    format!("\u{8d26}\u{53f7} \u{00b7} {}",suffix.to_uppercase())
}

pub fn overview(env: &Environment, db: &Connection) -> Result<V> {
    let mut q=db.prepare("SELECT a.game,a.account,COALESCE(a.alias,''),COALESCE(i.display_name,'')
        FROM accounts a LEFT JOIN account_identities i USING (game,account)
        WHERE a.game IN ('lol','val') AND a.account<>'' ORDER BY a.game,a.account")?;
    let rows=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let ids=rows.iter().filter(|r|r.0=="lol").map(|r|r.1.clone()).collect::<Vec<_>>();
    let mut matched=lol_by_account(&env.profile.join("AppData/Local/icreate-sdk/lol/iCreateLogs"),&ids);
    let mut views=Vec::new();
    for (game,account,alias,display) in rows {
        let data=if game=="lol" {matched.remove(&account)} else {None};
        let reason=match (game.as_str(),data.is_some()) {
            ("lol",true)=>"iCreate \u{8d26}\u{53f7}\u{5bf9}\u{5e94}\u{7684}\u{5f55}\u{5236}\u{65e5}\u{5fd7}",
            ("lol",false)=>"\u{672a}\u{627e}\u{5230}\u{6b64}\u{8d26}\u{53f7}\u{7684}\u{5f55}\u{5236}\u{8bbe}\u{7f6e}\u{5feb}\u{7167}",
            _=>"\u{5f55}\u{5236}\u{65e5}\u{5fd7}\u{672a}\u{6807}\u{8bb0}\u{6240}\u{5c5e}\u{8d26}\u{53f7}\u{ff0c}\u{65e0}\u{6cd5}\u{5f52}\u{5c5e}",
        };
        views.push(json!({"game":game,"account":account,"accountLabel":account_label(&account,&alias,&display),"scope":"account","write":false,"snapshot":data,"reason":reason}));
    }
    if let Some(data)=val_unattributed(&env.roaming.join("ACLOS/logs")) {
        views.push(json!({"game":"val","account":null,"accountLabel":null,"scope":"unattributed","write":false,"snapshot":data,
           "reason":"ACLOS highlight \u{65e5}\u{5fd7}\u{5feb}\u{7167}\u{ff0c}\u{8d26}\u{53f7}\u{672a}\u{786e}\u{8ba4}"}));
    }
    Ok(V::Array(views))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_omits_unrelated_values_and_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let value = json!({"enableRecord":false,"saveDir":dir.path(),"RecordingQuality":{"fps":"60","width":1920,"height":1080,"desc":"原画"},"unrelated":"private-data"});
        let res = snapshot(&value.to_string(), "12-14").unwrap();
        assert_eq!(res["fps"], 60);
        assert_eq!(res["enabled"], false);
        assert!(!res.to_string().contains("private-data"));
        assert!(snapshot("{\"RecordingQuality\": {}}", "").is_none());
        assert!(snapshot("partial line", "").is_none());
    }
    #[test]
    fn account_settings_never_borrow_another_recorder_snapshot() -> Result<()> {
        use aes::cipher::BlockEncryptMut;
        let d=tempfile::tempdir()?;
        let env=Environment {profile:d.path().into(),videos:d.path().join("videos"),roaming:d.path().join("Roaming"),drives:vec![]};
        let db=Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        let first="12345678-0000-4000-8000-000000000001";
        let second="12345678-0000-4000-8000-000000000002";
        let unknown="12345678-0000-4000-8000-000000000003";
        for (g,id,alias) in [("lol",first,"Mine"),("lol",second,""),("lol",unknown,""),("val","007","VAL Account")] {
            db.execute("INSERT INTO accounts VALUES(?1,?2,?3)",params![g,id,alias])?;
        }
        db.execute("INSERT INTO account_identities VALUES('lol',?1,'Verified Display Name',1,1)",[second])?;
        let data=|fps| json!({"saveDir":d.path(),"enableRecord":true,"RecordingQuality":{"fps":fps,"height":720,"width":1280,"bitrate":3500}}).to_string();
        let enc=|acct:&str,fps| {
            let hash=hex::encode(Sha256::digest(format!("10014{acct}")));
            let key=&hash.as_bytes()[..16];
            let plain=data(fps).into_bytes();
            let n=plain.len();
            let mut buf=plain;
            buf.resize(n+16,0);
            let codec=cbc::Encryptor::<aes::Aes128>::new_from_slices(key,key).unwrap();
            hex::encode(codec.encrypt_padded_mut::<Pkcs7>(&mut buf,n).unwrap())
        };
        let l=env.profile.join("AppData/Local/icreate-sdk/lol/iCreateLogs");
        fs::create_dir_all(&l)?;
        fs::write(l.join("main.old.log"),format!("[12-14 20:00:00] {}
",enc(first,10)))?;
        fs::write(l.join("main.log"),format!("[12-15 20:00:00] {}
[12-15 20:01:00] {}
[12-15 20:02:00] {}
",enc(first,30),enc(second,120),enc(first,60)))?;
        let v=env.roaming.join("ACLOS/logs");
        fs::create_dir_all(&v)?;
        fs::write(v.join("highlight.log"),format!("[12-15 20:00:00] {}
",data(144)))?;
        let views=overview(&env,&db)?;
        let rows=views.as_array().unwrap();
        let get=|id:&str| rows.iter().find(|r|r["account"]==id).unwrap();
        assert_eq!(get(first)["accountLabel"],"Mine");
        assert_eq!(get(first)["snapshot"]["fps"],60);
        assert_eq!(get(second)["accountLabel"],"Verified Display Name");
        assert_eq!(get(second)["snapshot"]["fps"],120);
        assert!(get(unknown)["snapshot"].is_null());
        assert!(get("007")["snapshot"].is_null());
        assert_eq!(rows.iter().find(|r|r["scope"]=="unattributed").unwrap()["snapshot"]["fps"],144);
        assert_eq!(rows.len(),5);
        Ok(())
    }

}
