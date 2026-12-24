use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
use moment::*;
use rusqlite::Connection;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};
use tempfile::{tempdir, TempDir};

fn atom(tag: &[u8; 4], body: Vec<u8>) -> Vec<u8> {
    let mut v = Vec::from(((body.len() + 8) as u32).to_be_bytes());
    v.extend(tag);
    v.extend(body);
    v
}
fn movie() -> Vec<u8> {
    let mut mvhd = vec![0; 20];
    mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
    mvhd[16..].copy_from_slice(&8000u32.to_be_bytes());
    let mut hdlr = vec![0; 12];
    hdlr[8..].copy_from_slice(b"vide");
    let mut stsd = vec![0; 44];
    stsd[40..42].copy_from_slice(&1280u16.to_be_bytes());
    stsd[42..].copy_from_slice(&720u16.to_be_bytes());
    let stbl = atom(b"stbl", atom(b"stsd", stsd));
    let mdia = atom(b"mdia", [atom(b"hdlr", hdlr), atom(b"minf", stbl)].concat());
    [
        atom(b"ftyp", b"isom".to_vec()),
        atom(b"moov", [atom(b"mvhd", mvhd), atom(b"trak", mdia)].concat()),
        atom(b"mdat", vec![0; 100]),
    ]
    .concat()
}
fn video(dir: &Path, name: &str) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    let p = dir.join(name);
    fs::write(&p, movie()).unwrap();
    fs::File::options()
        .write(true)
        .open(&p)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1700000000))
        .unwrap();
    p
}
struct Test {
    _root: TempDir,
    db: Connection,
    env: Environment,
}
fn setup() -> Test {
    let d = tempdir().unwrap();
    let env = Environment {
        profile: d.path().into(),
        roaming: d.path().join("roam"),
        videos: d.path().join("videos"),
        drives: vec![],
    };
    let db = open(&d.path().join("index")).unwrap();
    Test { _root: d, db, env }
}
fn seal(raw: &[u8], account: &str) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let digest = hex::encode(Sha256::digest(account.as_bytes()));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(
        &digest.as_bytes()[..32],
        &digest.as_bytes()[..16],
    )
    .unwrap();
    format!(
        "base64:{}",
        STANDARD.encode(enc.encrypt_padded_vec_mut::<Pkcs7>(raw))
    )
}
fn seal_hex(raw: &[u8], account: &str) -> String {
    let digest = hex::encode(Sha256::digest(account.as_bytes()));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(
        &digest.as_bytes()[..32],
        &digest.as_bytes()[..16],
    )
    .unwrap();
    hex::encode(enc.encrypt_padded_vec_mut::<Pkcs7>(raw))
}
const ACCOUNT: &str = "00000000-0000-4000-8000-000000000000";
const NAME: &str = "0123456789abcdef0123456789abcdef.mp4";
#[test]
fn ignore_temps_and_reuse_after_rename() {
    let mut t = setup();
    let dir = t.env.videos.join("lolhighlight").join(ACCOUNT);
    let p = video(&dir.join("123456789012"), NAME);
    video(&dir.join("videoExportTmp/tmp"), NAME);
    video(&dir.join("123456789012"), "temp-merge-4.mp4");
    video(&dir.join("123456789012"), "T-1.rofl");
    let s = scan(&mut t.db, &t.env).unwrap();
    assert_eq!((s.total, s.lol, s.file_only), (1, 1, 1));
    assert_eq!(scan(&mut t.db, &t.env).unwrap().reused, 1);
    edit(&mut t.db, &[1], "star", "").unwrap();
    edit(&mut t.db, &[1], "tag", "合集").unwrap();
    let dst = p.with_file_name("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4");
    fs::rename(&p, &dst).unwrap();
    assert!(verified(&t.db, 1).is_err());
    assert_eq!(scan(&mut t.db, &t.env).unwrap().offline, 0);
    let list = list_library(&t.db).unwrap();
    let v = &list["items"][0];
    assert_eq!(v["star"], true);
    assert_eq!(v["tags"][0], "合集");
    assert_eq!(v["duration"], 8000);
    edit(&mut t.db, &[1], "hide", "").unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().total, 0);
    assert!(dst.is_file());
    edit(&mut t.db, &[1], "restore", "").unwrap();
    assert_eq!(verified(&t.db, 1).unwrap(), dst);
    let offline = t.env.profile.join("offline");
    fs::rename(&dir, &offline).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().offline, 1);
    fs::rename(&offline, &dir).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().reused, 1);
}
#[test]
fn malformed_recording_does_not_enter_main_list() {
    let mut t = setup();
    let dir = t
        .env
        .videos
        .join("lolhighlight")
        .join(ACCOUNT)
        .join("record");
    let p = video(&dir, "record20260301-121212.mp4");
    fs::write(&p, b"still recording").unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().pending, 1);
    fs::File::options()
        .write(true)
        .open(&p)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1710000000))
        .unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().abnormal, 1);
    video(&dir, "record20260301-121212.mp4");
    assert_eq!(scan(&mut t.db, &t.env).unwrap().file_only, 1);
}
#[test]
fn custom_directory_duplicates_and_copy_never_overwrite() {
    let mut t = setup();
    let dir = t.env.profile.join("历史录像");
    let p = video(&dir, "first.mp4");
    video(&dir, "other.mp4");
    add_source(&t.db, "lol", &dir).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().total, 2);
    let hashes = find_duplicates(&mut t.db).unwrap();
    assert_eq!(hashes["groups"], 1);
    assert_eq!(hashes["files"], 2);
    let target = t.env.profile.join("out");
    fs::create_dir(&target).unwrap();
    assert_eq!(copy_batch(&t.db, &[1, 2], &target, false).unwrap(), 2);
    assert!(copy_batch(&t.db, &[1, 2], &target, false).is_err());
    assert_eq!(copy_batch(&t.db, &[1, 2], &target, true).unwrap(), 2);
    assert_eq!(fs::read(p).unwrap(), movie());
    assert!(verified(&t.db, 999).is_err());
}
#[test]
fn encrypted_fixture_roundtrip_and_transaction_rollback() {
    let mut t = setup();
    let dir = t.env.videos.join("wonderfulVideos12345").join(ACCOUNT);
    let p = video(&dir, NAME);
    let folder = t.env.roaming.join("ACLOS/WonderfulDb");
    fs::create_dir_all(&folder).unwrap();
    let db = folder.join("12345");
    let doc = json!({"key_wonderful_list_12345":[{"matches_id":ACCOUNT,"map":{"map_id":"/Game/Maps/Test"},"mode":"标准","agent":{"agent_name":"测试角色"},"stats":{"has_won":true},"videos":[{"video_src":p,"video_duration":8000,"video_type":"击杀集锦","video_size":movie().len()}]}]});
    let digest = hex::encode(Sha256::digest(b"12345"));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(
        &digest.as_bytes()[..32],
        &digest.as_bytes()[..16],
    )
    .unwrap();
    let data = hex::encode(enc.encrypt_padded_vec_mut::<Pkcs7>(doc.to_string().as_bytes()));
    fs::write(&db, &data).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().linked, 1);
    assert_eq!(fs::read_to_string(&db).unwrap(), data);
    fs::write(&db, "invalid").unwrap();
    let s = scan(&mut t.db, &t.env).unwrap();
    assert_eq!(s.linked, 1);
    assert!(!s.warnings.is_empty());
    assert_eq!(fs::read_to_string(&db).unwrap(), "invalid");
    fs::remove_file(&db).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().linked, 1);
}

#[test]
fn incomplete_match_keeps_valid_video_playable() {
    let mut t = setup();
    let dir = t.env.videos.join("wonderfulVideos12345").join(ACCOUNT);
    let p = video(&dir, NAME);
    let folder = t.env.roaming.join("ACLOS/WonderfulDb");
    fs::create_dir_all(&folder).unwrap();
    let db = folder.join("12345");
    let doc = json!({"key_wonderful_list_12345":[{"matches_id":"","stats":{"has_won":true},"videos":[{"video_src":p,"video_duration":8000,"video_type":"击杀集锦","video_size":movie().len()}]}]});
    let digest = hex::encode(Sha256::digest(b"12345"));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(
        &digest.as_bytes()[..32],
        &digest.as_bytes()[..16],
    )
    .unwrap();
    fs::write(&db, hex::encode(enc.encrypt_padded_vec_mut::<Pkcs7>(doc.to_string().as_bytes()))).unwrap();
    let s = scan(&mut t.db, &t.env).unwrap();
    assert_eq!((s.total, s.abnormal), (1, 0));
    let list = list_library(&t.db).unwrap();
    assert_eq!(list["items"][0]["issue"], "");
    assert_eq!(list["items"][0]["metadataIssue"], "对局信息不完整");
}

#[test]
fn val_special_modes_and_custom_games_are_normal_missing_agents_are_diagnostic_only() {
    let mut t = setup();
    let dir = t.env.videos.join("wonderfulVideos12345");
    let ability = video(&dir, "ability.mp4");
    let range = video(&dir, "range.mp4");
    let custom = video(&dir, "custom.mp4");
    let unnamed = video(&dir, "unnamed.mp4");
    let videos = |p: &Path| {
        json!([{"video_src": p, "video_duration": 8000, "video_type": "击杀集锦", "video_size": movie().len()}])
    };
    let doc = json!({"key_wonderful_list_12345": [
        {"matches_id": "ability", "agent": {"agent_name": "AbilityDraftAgent"}, "map": {"map_id": "/Game/Maps/AbilityDraft"}, "mode": "abilitydraftarena", "stats": {"has_won": false}, "videos": videos(&ability)},
        {"matches_id": "range", "agent": {"agent_name": ""}, "map": {"map_id": "/Game/Maps/RangeV2"}, "mode": "shootingrange", "stats": {"has_won": false}, "videos": videos(&range)},
        {"matches_id": "custom", "agent": {"agent_name": "Neon"}, "map": {"map_id": "/Game/Maps/SummonerRift"}, "mode": "customgame", "stats": {"has_won": false}, "videos": videos(&custom)},
        {"matches_id": "unnamed", "agent": {"agent_name": ""}, "map": {"map_id": "/Game/Maps/Test"}, "mode": "竞技模式", "stats": {"has_won": false}, "videos": videos(&unnamed)}
    ]});
    let digest = hex::encode(Sha256::digest(b"12345"));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(
        &digest.as_bytes()[..32],
        &digest.as_bytes()[..16],
    )
    .unwrap();
    let folder = t.env.roaming.join("ACLOS/WonderfulDb");
    fs::create_dir_all(&folder).unwrap();
    fs::write(
        folder.join("12345"),
        hex::encode(enc.encrypt_padded_vec_mut::<Pkcs7>(doc.to_string().as_bytes())),
    )
    .unwrap();
    let s = scan(&mut t.db, &t.env).unwrap();
    assert_eq!((s.abnormal, s.linked), (0, 4));
    for (p, label) in [
        (&ability, ""),
        (&range, ""),
        (&custom, ""),
        (&unnamed, "无法识别名字"),
    ] {
        let got: String = t
            .db
            .query_row(
                "SELECT issue FROM videos WHERE path=?1",
                [p.to_string_lossy().as_ref()],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(got, label);
    }
    let list = list_library(&t.db).unwrap();
    for item in list["items"].as_array().unwrap() {
        assert_eq!(item["issue"], "");
        if item["match"] == "custom" {
            assert_eq!(item["mode"], "自定义游戏");
        }
        if item["match"] == "unnamed" {
            assert_eq!(item["metadataIssue"], "无法识别名字");
        }
    }
}

#[test]
fn rescan_repairs_only_verified_special_mode_labels_without_reprobing_media() {
    let mut t = setup();
    let dir = t.env.profile.join("synthetic-val-modes");
    fs::create_dir(&dir).unwrap();
    add_source(&t.db, "val", &dir).unwrap();
    // Exercise the persisted, normalized recording index, not the game client's data.
    let cases = [
        ("range", "shootingrange", "RangeV2", "", "靶场", ""),
        ("draft", "AbilityDraftArena", "AbilityDraft", "AbilityDraftAgent", "无法识别名字", ""),
        ("map_only", "", "RangeV2", "", "靶场", ""),
        ("named", "shootingrange", "Range", "Neon", "靶场", ""),
        ("broken", "shootingrange", "RangeV2", "", "", "缺少 moov"),
        ("ordinary", "competitive", "Ascent", "", "无法识别名字", "无法识别名字"),
        ("wrong_mode", "competitive", "AbilityDraft", "AbilityDraftAgent", "", "无法识别名字"),
        ("padded", "competitive", "Ascent", " AbilityDraftAgent ", "", "无法识别名字"),
        ("blank", "competitive", "Ascent", "   ", "", "无法识别名字"),
        ("empty_match", "", "", "", "对局信息不完整", "对局信息不完整"),
    ];
    for (name, ..) in cases {
        let path = video(&dir, &format!("{name}.mp4"));
        if name == "broken" {
            fs::write(&path, [atom(b"ftyp", b"isom".to_vec()), atom(b"mdat", vec![0; 100])].concat()).unwrap();
            fs::File::options().write(true).open(path).unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_secs(1700000000)).unwrap();
        }
    }
    scan(&mut t.db, &t.env).unwrap();
    for (name, mode, map, hero, legacy, _) in cases {
        let path = dir.join(format!("{name}.mp4"));
        let path = path.to_str().unwrap();
        t.db.execute("INSERT INTO matches(account,mid,meta) VALUES('test',?1,?2)",
            rusqlite::params![name, json!({"mode":mode,"map":map,"hero":hero}).to_string()]).unwrap();
        t.db.execute("INSERT INTO official(key,account,mid,size,extra,processing)
            SELECT key,'test',?2,size,'{}',0 FROM videos WHERE path=?1", [path, name]).unwrap();
        if !legacy.is_empty() {
            t.db.execute("UPDATE videos SET issue=?1 WHERE path=?2", [legacy,path]).unwrap();
        }
    }
    // Same path but wrong official file size: the mode must not manufacture a link.
    let unrelated = video(&dir, "mismatch.mp4");
    t.db.execute("INSERT INTO official(key,account,mid,size,extra,processing) VALUES(?1,'test','draft',1,'{}',0)",
        [file_key(&unrelated)]).unwrap();
    let report = scan(&mut t.db, &t.env).unwrap();
    assert_eq!(report.reused, cases.len());
    assert_eq!((report.abnormal, report.linked, report.file_only), (1, 9, 1));
    let list = list_library(&t.db).unwrap();
    let items = list["items"].as_array().unwrap();
    for (name, _, _, hero, _, issue) in cases {
        let item = items.iter().find(|it| it["match"] == name).unwrap();
        if matches!(issue, "无法识别名字" | "对局信息不完整") {
            assert_eq!(item["issue"], "", "{name}");
            assert_eq!(item["metadataIssue"], issue, "{name}");
        } else {
            assert_eq!(item["issue"], issue, "{name}");
        }
        assert_eq!(item["linked"], true);
        if hero.trim() == "AbilityDraftAgent" {
            assert!(item["hero"].is_null());
        } else {
            assert_eq!(item["hero"], hero);
        }
    }
    let unmatched = items.iter().find(|it| it["path"].as_str()==unrelated.to_str()).unwrap();
    assert_eq!(unmatched["linked"], false);
    assert!(unmatched["hero"].is_null());
}

#[test]
fn special_mode_cannot_override_conflicting_native_account_or_match_folder() {
    let mut t = setup();
    let mid = "aaaaaaaa-1111-4111-8111-111111111111";
    let other_mid = "bbbbbbbb-2222-4222-8222-222222222222";
    let file = video(&t.env.videos.join("wonderfulVideos12345").join(mid), NAME);
    let key = file_key(&file);
    let meta = json!({"mode":"shootingrange","map":"RangeV2","hero":""}).to_string();
    for (account, official_mid) in [("67890", mid), ("12345",other_mid), ("12345",mid)] {
        t.db.execute("INSERT INTO matches(account,mid,meta) VALUES(?1,?2,?3)", [account,official_mid,&meta]).unwrap();
    }
    t.db.execute("INSERT INTO official(key,account,mid,size,extra,processing) VALUES(?1,'67890',?2,?3,'{}',0)",
        rusqlite::params![key,mid,movie().len()]).unwrap();
    for (account,official_mid,expected) in [
        ("67890",mid,"对局资料冲突"), ("12345",other_mid,"对局资料冲突"), ("12345",mid,""),
    ] {
        t.db.execute("UPDATE official SET account=?1,mid=?2 WHERE key=?3", [account,official_mid,&key]).unwrap();
        let report = scan(&mut t.db, &t.env).unwrap();
        assert_eq!(report.abnormal, i64::from(!expected.is_empty()));
        let list = list_library(&t.db).unwrap();
        let item = &list["items"][0];
        assert_eq!(item["issue"],expected);
        assert_eq!(item["account"],"12345");
        assert_eq!(item["linked"],true); // This patch changes classification, not official-link semantics.
    }
}

#[test]
fn custom_games_normalize_lol_namespace_but_not_real_conflicts_or_val_accounts() {
    let t=setup();
    let account="11111111-2222-3333-4444-555555555555";
    let mid="123456789012";
    let other="123456789013";
    let meta=json!({"mode":"自定义游戏","hero":"Ahri"}).to_string();
    for (i,game,video_account,official_account,official_mid,expected) in [
        (1,"lol",account,format!("lol:{account}"),mid,""),
        (2,"lol",account,"lol:99999999-2222-3333-4444-555555555555".into(),mid,"对局资料冲突"),
        (3,"lol",account,format!("lol:{account}"),other,"对局资料冲突"),
        (4,"val","12345","12345".into(),mid,""),
        (5,"val","12345","lol:12345".into(),mid,"对局资料冲突"),
    ] {
        let key=format!("custom-{i}");
        t.db.execute("INSERT INTO videos(id,key,path,game,account,mid,size,issue) VALUES(?1,?2,?2,?3,?4,?5,128,'')",
            rusqlite::params![i,key,game,video_account,mid]).unwrap();
        t.db.execute("INSERT OR REPLACE INTO matches(account,mid,meta) VALUES(?1,?2,?3)",
            rusqlite::params![official_account,official_mid,meta]).unwrap();
        t.db.execute("INSERT INTO official(key,account,mid,size) VALUES(?1,?2,?3,128)",
            rusqlite::params![key,official_account,official_mid]).unwrap();
        t.db.execute_batch(include_str!("../src/match_file_issues.sql")).unwrap();
        assert_eq!(t.db.query_row::<String,_,_>("SELECT issue FROM videos WHERE id=?1",[i],|r|r.get(0)).unwrap(),expected);
    }
}
#[test]
fn disallow_export_into_client_and_manage_collections() {
    let mut t = setup();
    let folder = t.env.roaming.join("ACLOS");
    fs::create_dir_all(&folder).unwrap();
    assert!(!output_directory(&folder));
    let dir = t.env.videos.clone();
    video(&dir, "game.mp4");
    add_source(&t.db, "val", &dir).unwrap();
    scan(&mut t.db, &t.env).unwrap();
    assert!(copy_batch(&t.db, &[1], &folder, false).is_err());
    edit(&mut t.db, &[], "createCollection", "常看").unwrap();
    edit(&mut t.db, &[1], "collection", "常看").unwrap();
    assert_eq!(
        list_library(&t.db).unwrap()["items"][0]["collection"],
        "常看"
    );
    edit(&mut t.db, &[], "removeCollection", "常看").unwrap();
    assert_eq!(list_library(&t.db).unwrap()["items"][0]["collection"], "");
    assert!(verified(&t.db, 1).is_ok());
    assert!(edit(&mut t.db, &[1], "setConfig", "on").is_err());
}

#[test]
fn move_and_restore_keep_logical_keys_and_protect_sidecars() {
    let mut t = setup();
    let root = t
        .env
        .videos
        .join("lolhighlight")
        .join(ACCOUNT)
        .join("123456789012");
    let path = video(&root, NAME);
    use base64::{engine::general_purpose::STANDARD, Engine};
    // Synthetic iCreate data for the same group. No client/database fixtures.
    let doc = json!([{"gameInfo":{"matches_id":"123456789012","player_id":17,"map_name":"测试地图","stats":{"heroName":"测试角色","mode_name":"测试模式","battle_result":1,"has_won":false}},
       "videos":[{"highLightName":"击杀集锦","videoSrc":path,"videoSize":movie().len(),"duration":8000,"fps":60,
       "clips":[{"start":0,"duration":8000,"events":[{"name":"击杀","key":"event_123456789012_17_10014001_0_8000","beginTime":0,"endTime":8000,"anchors":[{"time":1000,"prefix":5}]}]}]}]}]);
    let digest = hex::encode(Sha256::digest(ACCOUNT.as_bytes()));
    let enc = cbc::Encryptor::<aes::Aes256>::new_from_slices(
        &digest.as_bytes()[..32],
        &digest.as_bytes()[..16],
    )
    .unwrap();
    let data = format!(
        "base64:{}",
        STANDARD.encode(enc.encrypt_padded_vec_mut::<Pkcs7>(doc.to_string().as_bytes()))
    );
    let dbdir = t.env.roaming.join("icreate-pc-lol/wonderfulDb");
    fs::create_dir_all(&dbdir).unwrap();
    fs::write(dbdir.join(ACCOUNT), &data).unwrap();
    let cover = root.join("x.jpeg");
    fs::write(&cover, [255, 216, 1, 2]).unwrap();
    fs::File::options()
        .write(true)
        .open(&cover)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1700000000))
        .unwrap();
    let vol = std::env::var_os("MOMENT_TEST_VOLUME").map(|d| {
        tempfile::Builder::new()
            .prefix("mymoment-test-")
            .tempdir_in(d)
            .unwrap()
    });
    let dst = vol
        .as_ref()
        .map(|d| d.path())
        .unwrap_or(&t.env.profile)
        .join("target");
    fs::create_dir(&dst).unwrap();
    scan(&mut t.db, &t.env).unwrap();
    edit(&mut t.db, &[1], "star", "").unwrap();
    let extra = root.join("e_d_123456789012");
    fs::write(&extra, "do not touch").unwrap();
    assert!(relocate::plan(&t.db, 1, &dst).is_err());
    fs::remove_file(&extra).unwrap();
    let plan = relocate::plan(&t.db, 1, &dst).unwrap();
    let result = relocate::execute(&t.db, plan).unwrap();
    assert!(result.contains("验证通过"), "{result}");
    assert!(is_reparse(&root));
    assert_eq!(fs::read(&path).unwrap(), movie());
    let moved = scan(&mut t.db, &t.env).unwrap();
    assert_eq!(
        (moved.total, moved.offline, moved.linked, moved.lol_events),
        (1, 0, 1, 1)
    );
    let library = list_library(&t.db).unwrap();
    assert_eq!(library["items"][0]["hero"], "测试角色");
    assert_eq!(library["items"][0]["won"], serde_json::Value::Null);
    assert_eq!(markers(&t.db, 1).unwrap()[0]["ms"], 1000);
    let new_path = verified(&t.db, 1).unwrap();
    assert!(new_path.starts_with(&dst));
    assert_eq!(list_library(&t.db).unwrap()["items"][0]["star"], true);
    assert!(relocate::restore(&t.db, 1).unwrap().contains("解除"));
    assert!(!is_reparse(&root));
    assert_eq!(fs::read(&path).unwrap(), movie());
    assert!(!new_path.exists());
    assert_eq!(fs::read_to_string(dbdir.join(ACCOUNT)).unwrap(), data);
    assert_eq!(scan(&mut t.db, &t.env).unwrap().total, 1);
    assert_eq!(verified(&t.db, 1).unwrap(), path);
}

#[test]
fn native_temporary_recordings_never_become_unwanted_offline_ghosts() {
    for (game,account,leaf) in [(
        "val","wonderfulVideos001","20261215-024500.mp4"
    ), (
        "lol",ACCOUNT,"record20261215-024500.mp4"
    )] {
    let mut t = setup();
    let source = t.env.videos.join("manual-val-folder");
    let dir = source.join(account).join("record");
    let p = video(&dir, leaf);
    let set_time = |p: &Path, time| {
        fs::File::options().write(true).open(p).unwrap().set_modified(time).unwrap()
    };
    let now = std::time::SystemTime::now();
    set_time(&p, now - Duration::from_secs(30));
    let ordinary = video(&source, leaf);
    set_time(&ordinary, now - Duration::from_secs(30));
    add_source(&t.db, game, &source).unwrap();
    let report = scan(&mut t.db, &t.env).unwrap();
    assert_eq!(report.total, 1);
    assert_eq!(report.pending, 1);
    set_time(&p, now - Duration::from_secs(181));
    assert_eq!(scan(&mut t.db, &t.env).unwrap().total, 2);
    let id: i64 = t.db.query_row("SELECT id FROM videos WHERE path=?1", [p.to_string_lossy().as_ref()], |r| r.get(0)).unwrap();
    let archive = t.env.profile.join("parked");
    fs::rename(&p, &archive).unwrap();
    let report = scan(&mut t.db, &t.env).unwrap();
    assert_eq!((report.total, report.offline), (1, 0));
    let in_db: i64 = t.db.query_row("SELECT count(*) FROM videos WHERE id=?1 AND NOT online AND NOT hidden", [id], |r| r.get(0)).unwrap();
    assert_eq!(in_db, 1);
    assert_eq!(list_library(&t.db).unwrap()["items"].as_array().unwrap().len(), 1);
    edit(&mut t.db, &[id], "star", "").unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().offline, 1);
    assert!(list_library(&t.db).unwrap()["items"].as_array().unwrap().iter().any(|v| v["id"]==id && v["star"]==true));
    edit(&mut t.db, &[id], "star", "").unwrap();
    t.db.execute("INSERT INTO official SELECT key,'example','m','', '',size+1,'{}',0 FROM videos WHERE id=?1", [id]).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().offline, 1);
    t.db.execute("DELETE FROM official", []).unwrap();
    let disconnected=t.env.profile.join("disconnected");
    fs::rename(&dir,&disconnected).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().offline, 1);
    fs::rename(&disconnected,&dir).unwrap();
    fs::rename(&archive,&p).unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().offline, 0);
    assert!(list_library(&t.db).unwrap()["items"].as_array().unwrap().iter().any(|v|v["id"]==id && v["online"]==true));
    }
}

#[test]
fn rescan_reclassifies_after_match_info_becomes_available() {
    let mut t = setup();
    let dir = t.env.videos.join("wonderfulVideos12345").join(ACCOUNT);
    let p = video(&dir, NAME);
    let folder = t.env.roaming.join("ACLOS/WonderfulDb");
    fs::create_dir_all(&folder).unwrap();
    let index = folder.join("12345");
    let missing = json!({"key_wonderful_list_12345":[{"matches_id":"","stats":{"has_won":true},"videos":[{"video_src":p,"video_duration":8000,"video_type":"击杀集锦","video_size":movie().len()}]}]});
    fs::write(&index, seal_hex(missing.to_string().as_bytes(), "12345")).unwrap();
    let first = scan(&mut t.db, &t.env).unwrap();
    assert_eq!(first.abnormal, 0);
    let first_items = list_library(&t.db).unwrap();
    assert_eq!(first_items["items"][0]["issue"], "");
    assert_eq!(first_items["items"][0]["metadataIssue"], "对局信息不完整");
    let issue: String = t
        .db
        .query_row("SELECT issue FROM videos WHERE path=?1", [p.to_string_lossy().as_ref()], |r| r.get(0))
        .unwrap();
    assert_eq!(issue, "对局信息不完整");

    let fixed = json!({"key_wonderful_list_12345":[{"matches_id":"","agent":{"agent_name":"暮蝶"},"map":{"map_id":"/Game/Maps/Ascent"},"mode":"竞技模式","stats":{"has_won":true},"videos":[{"video_src":p,"video_duration":8000,"video_type":"击杀集锦","video_size":movie().len()}]}]});
    fs::write(&index, seal_hex(fixed.to_string().as_bytes(), "12345")).unwrap();
    fs::File::options()
        .write(true)
        .open(&index)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1700000001))
        .unwrap();
    let second = scan(&mut t.db, &t.env).unwrap();
    assert!(second.reused > 0);
    assert_eq!(second.abnormal, 0);
    let issue: String = t
        .db
        .query_row("SELECT issue FROM videos WHERE path=?1", [p.to_string_lossy().as_ref()], |r| r.get(0))
        .unwrap();
    assert_eq!(issue, "");

    // 真正的读取错误不是派生标签，重扫不能把它清掉。
    fs::write(&p, b"not a video").unwrap();
    fs::File::options()
        .write(true)
        .open(&p)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1700000002))
        .unwrap();
    assert_eq!(scan(&mut t.db, &t.env).unwrap().abnormal, 1);
    let broken: String = t
        .db
        .query_row("SELECT issue FROM videos WHERE path=?1", [p.to_string_lossy().as_ref()], |r| r.get(0))
        .unwrap();
    assert!(!broken.is_empty());
    assert_ne!(broken, "对局信息不完整");
    assert_eq!(scan(&mut t.db, &t.env).unwrap().reused, 1);
    let again: String = t
        .db
        .query_row("SELECT issue FROM videos WHERE path=?1", [p.to_string_lossy().as_ref()], |r| r.get(0))
        .unwrap();
    assert_eq!(again, broken);
}

fn lol_sidecar(params: serde_json::Value) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::Write;
    let rows = vec![json!({"data": json!({"params": params}).to_string()})];
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(&serde_json::to_vec(&rows).unwrap()).unwrap();
    seal(STANDARD.encode(gz.finish().unwrap()).as_bytes(), ACCOUNT)
}

#[test]
fn history_patch_reapplies_after_official_index_rebuild() {
    let mut t = setup();
    let root = t.env.videos.join("lolhighlight").join(ACCOUNT);
    // 同局两段录像：A 未被官方索引收录，且路径排在已关联的 B 前面。
    let a = video(&root.join("123456789012"), "00000000000000000000000000000000.mp4");
    let p1 = video(&root.join("123456789012"), NAME);
    assert!(file_key(&a) < file_key(&p1));
    let p2 = video(&root.join("123456789013"), NAME);
    let a2 = video(&root.join("123456789013"), "00000000000000000000000000000000.mp4");
    assert!(file_key(&a2) < file_key(&p2));
    let one = |p: &Path| json!([{"highLightName":"击杀集锦","videoSrc":p,"videoSize":movie().len(),"duration":8000,"fps":60}]);
    let mut doc = json!([
        {"gameInfo":{"matches_id":"123456789012","player_id":17,"map_name":"嚎哭深渊",
            "stats":{"heroName":"测试角色","heroEnName":"Neon","mode_name":"大乱斗","battle_result":1,"has_won":false}},
         "videos":one(&p1)},
        {"gameInfo":{"matches_id":"123456789013","player_id":17,"map_name":"",
            "stats":{"heroName":"测试角色","heroEnName":"Neon","mode_name":"CLASSIC","battle_result":1,"has_won":false}},
         "videos":one(&p2)}
    ]);
    let dbdir = t.env.roaming.join("icreate-pc-lol/wonderfulDb");
    fs::create_dir_all(&dbdir).unwrap();
    let index = dbdir.join(ACCOUNT);
    fs::write(&index, seal(doc.to_string().as_bytes(), ACCOUNT)).unwrap();
    let params1 = json!({"ullGameID":"123456789012","dwWinningTeamID":100,"dwMapID":12,"dwQueueId":2400,"szGameMode":"KIWI","bIsRanked":0,
        "astPlayerList":[{"szPlayerPuuid":ACCOUNT,"szHeroName":"Neon","dwTeamID":100}]});
    let params2 = json!({"ullGameID":"123456789013","dwWinningTeamID":100,"dwMapID":11,"dwQueueId":null,"szGameMode":"CLASSIC","bIsRanked":1,
        "astPlayerList":[{"szPlayerPuuid":ACCOUNT,"szHeroName":"Neon","dwTeamID":100}]});
    fs::write(root.join("123456789012").join("e_d_123456789012"), lol_sidecar(params1)).unwrap();
    fs::write(root.join("123456789013").join("e_d_123456789013"), lol_sidecar(params2)).unwrap();
    scan(&mut t.db, &t.env).unwrap();
    let meta = |t: &Test, mid: &str| -> serde_json::Value {
        let s: String = t
            .db
            .query_row(
                "SELECT meta FROM matches WHERE account=?1 AND mid=?2",
                rusqlite::params![format!("lol:{ACCOUNT}"), mid],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&s).unwrap()
    };
    let view = |t: &Test, p: &Path| -> serde_json::Value {
        list_library(&t.db).unwrap()["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["path"].as_str() == p.to_str())
            .cloned()
            .unwrap()
    };
    for p in [&a, &p1] {
        assert_eq!(view(&t, p)["mode"], "海克斯大乱斗");
        assert_eq!(view(&t, p)["map"], "");
    }
    for p in [&a2, &p2] {
        assert_eq!(view(&t, p)["mode"], "排位模式");
        assert_eq!(view(&t, p)["map"], "召唤师峡谷");
    }
    assert_eq!(meta(&t, "123456789012")["mode"], "海克斯大乱斗");
    assert_eq!(meta(&t, "123456789013")["map"], "召唤师峡谷");
    assert_eq!(meta(&t, "123456789013")["mode"], "排位模式");

    // 刷新官方索引（文件内容变化触发重建），历史文件保持不变。
    doc.as_array_mut().unwrap().push(json!({
        "gameInfo":{"matches_id":"123456789014","player_id":17,"map_name":"测试","stats":{"heroName":"测试角色","heroEnName":"Neon","mode_name":"大乱斗","battle_result":1,"has_won":false}},
        "videos":[]
    }));
    fs::write(&index, seal(doc.to_string().as_bytes(), ACCOUNT)).unwrap();
    fs::File::options()
        .write(true)
        .open(&index)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1700000003))
        .unwrap();
    scan(&mut t.db, &t.env).unwrap();
    for p in [&a, &p1] {
        assert_eq!(view(&t, p)["mode"], "海克斯大乱斗");
        assert_eq!(view(&t, p)["map"], "");
    }
    for p in [&a2, &p2] {
        assert_eq!(view(&t, p)["mode"], "排位模式");
        assert_eq!(view(&t, p)["map"], "召唤师峡谷");
    }
    assert_eq!(meta(&t, "123456789012")["mode"], "海克斯大乱斗");
    assert_eq!(meta(&t, "123456789013")["map"], "召唤师峡谷");
    assert_eq!(meta(&t, "123456789013")["mode"], "排位模式");
}
