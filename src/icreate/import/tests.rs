use super::*;
use crate::{list_library, markers as library_markers, open, scan, Environment};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, UNIX_EPOCH},
};
use tempfile::TempDir;

// Intentionally synthetic accounts, match IDs, paths and media. New tests
// start at the verified-document boundary, not at the format reader.
const ACCT: &str = "00000000-0000-4000-8000-000000000001";
const OTHER: &str = "00000000-0000-4000-8000-000000000002";
const OLD: &str = "900000000001";
const NEW: &str = "900000000002";
const EXTRA: &str = "900000000003";
const FOURTH: &str = "900000000004";
const INDEX: &str = "synthetic-index";
const CLIP: &str = "00000000000000000000000000000001.mp4";
const CLIP_2: &str = "00000000000000000000000000000002.mp4";

struct Test {
    _root: TempDir,
    env: Environment,
    db: Connection,
}
fn test() -> Test {
    let dir = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(dir.path()).unwrap();
    let env = Environment {
        profile: root.clone(),
        videos: root.join("videos"),
        roaming: root.join("roam"),
        drives: Vec::new(),
    };
    let db = open(&root.join("index")).unwrap();
    Test {
        _root: dir,
        env,
        db,
    }
}
fn atom(tag: &[u8; 4], data: Vec<u8>) -> Vec<u8> {
    let mut out = ((data.len() + 8) as u32).to_be_bytes().to_vec();
    out.extend(tag);
    out.extend(data);
    out
}
fn video(t: &Test, account: &str, dir: &str, filename: &str) -> PathBuf {
    let folder = t.env.videos.join("lolhighlight").join(account).join(dir);
    fs::create_dir_all(&folder).unwrap();
    let mut mvhd = vec![0; 20];
    mvhd[12..16].copy_from_slice(&1000_u32.to_be_bytes());
    mvhd[16..20].copy_from_slice(&8000_u32.to_be_bytes());
    let mut hdlr = vec![0; 12];
    hdlr[8..12].copy_from_slice(b"vide");
    let mut stsd = vec![0; 44];
    stsd[40..42].copy_from_slice(&1280_u16.to_be_bytes());
    stsd[42..44].copy_from_slice(&720_u16.to_be_bytes());
    let stbl = atom(b"stbl", atom(b"stsd", stsd));
    let mdia = atom(b"mdia", [atom(b"hdlr", hdlr), atom(b"minf", stbl)].concat());
    let bytes = [
        atom(b"ftyp", b"isom".to_vec()),
        atom(b"moov", [atom(b"mvhd", mvhd), atom(b"trak", mdia)].concat()),
        atom(b"mdat", vec![0; 100]),
    ]
    .concat();
    let p = folder.join(filename);
    fs::write(&p, bytes).unwrap();
    fs::File::options()
        .write(true)
        .open(&p)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_700_000_000))
        .unwrap();
    p
}
fn alternate_spelling(path: &Path, between: &str) -> String {
    let sep = std::path::MAIN_SEPARATOR;
    format!(
        "{}{sep}{between}{}",
        path.parent().unwrap().display(),
        path.file_name().unwrap().to_string_lossy()
    )
}
fn clip(mid: &str, p: &Path) -> Value {
    json!({
        "videoSrc": p, "videoSize": fs::metadata(p).unwrap().len(),
        "highLightName": "击杀集锦", "duration": 8000, "fps": 60,
        "clips": [{
            "start": 0, "duration": 8000,
            "events": [{"name": "击杀", "key": format!("event_{mid}_17_10014001_0_8000"),
                "beginTime": 0, "endTime": 8000, "anchors": [{"prefix": 5, "time": 1000}]}],
        }],
    })
}
fn game(mid: &str, videos: Value) -> Value {
    json!({
        "gameInfo": {
            "matches_id": mid, "player_id": 17, "matches_time": 1_700_000_000,
            "queue_id": 420, "map_name": "fixture map",
            "stats": {
                "heroName": "合成英雄", "heroEnName": "Syndra",
                "battle_result": 2, "has_won": true, "kills": 0, "deaths": 3, "assists": 12,
            },
        },
        "videos": videos,
    })
}
fn commit(db: &mut Connection, token: &str, value: Value) -> Result<Outcome, Stage> {
    apply(
        db,
        INDEX,
        ACCT,
        token,
        serde_json::to_vec(&value).unwrap(),
        || true,
    )
}
fn full(db: &Connection) -> (String, i64) {
    db.query_row(
        "SELECT fingerprint,count FROM scan_state WHERE source=?1",
        [INDEX],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .unwrap()
}
fn match_meta(db: &Connection, mid: &str) -> Option<Value> {
    let out: Option<String> = db
        .query_row(
            "SELECT meta FROM matches WHERE account=?1 AND mid=?2",
            params![format!("lol:{ACCT}"), mid],
            |r| r.get(0),
        )
        .optional()
        .unwrap();
    out.map(|s| serde_json::from_str(&s).unwrap())
}
fn ownership(db: &Connection, p: &Path) -> Option<(String, String)> {
    db.query_row(
        "SELECT account,mid FROM official WHERE key=?1",
        [file_key(p)],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .unwrap()
}
fn assert_group(t: &mut Test, record: &Path, highlight: &Path) {
    scan(&mut t.db, &t.env).unwrap();
    let lib = list_library(&t.db).unwrap();
    let selected = lib["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["path"] == json!(record) || v["path"] == json!(highlight))
        .collect::<Vec<_>>();
    assert_eq!(selected.len(), 2);
    for row in selected {
        assert_eq!(row["online"], true);
        assert_eq!(row["issue"], "");
        assert_eq!(row["linked"], true);
        assert_eq!(
            (&row["game"], &row["account"], &row["match"]),
            (&json!("lol"), &json!(ACCT), &json!(NEW))
        );
        assert_eq!(verified_kda(row), Some([0, 3, 12]));
        assert_eq!(
            row["kind"],
            if row["path"] == json!(record) {
                "全程录像"
            } else {
                "击杀集锦"
            }
        );
        assert_eq!(
            library_markers(&t.db, row["id"].as_i64().unwrap()).unwrap()[0]["ms"],
            1000
        );
    }
}

#[test]
fn mixed_document_saves_a_verified_full_record_and_highlight_together() {
    let mut t = test();
    let old = video(&t, ACCT, OLD, CLIP);
    assert_eq!(
        commit(
            &mut t.db,
            "initial",
            json!([game(OLD, json!([clip(OLD, &old)]))])
        ),
        Ok(Outcome::Complete)
    );
    let record = video(&t, ACCT, "record", "record20260101-000000.mp4");
    let highlight = video(&t, ACCT, NEW, CLIP);
    let broken = video(&t, ACCT, NEW, CLIP_2);
    let mut invalid_video = clip(NEW, &broken);
    invalid_video["videoSize"] = json!("incorrect type");
    let mut directory_spelling = clip(NEW, &broken);
    directory_spelling["videoSrc"] = json!(format!(
        "{}{}.",
        broken.display(),
        std::path::MAIN_SEPARATOR
    ));
    scan(&mut t.db, &t.env).unwrap();
    let before = list_library(&t.db).unwrap();
    let before = before["items"].as_array().unwrap();
    let previous_record = before
        .iter()
        .find(|row| row["path"] == json!(record))
        .unwrap();
    let previous_highlight = before
        .iter()
        .find(|row| row["path"] == json!(highlight))
        .unwrap();
    assert_eq!(previous_record["linked"], false);
    assert_eq!(previous_record["match"], "");
    assert_eq!(previous_highlight["linked"], false);
    assert_eq!(previous_highlight["match"], NEW);
    let mut continuous = clip(NEW, &record);
    continuous["highLightName"] = json!("全程录像");
    let record_row = game(NEW, json!([continuous]));
    let mut highlight_doc = clip(NEW, &highlight);
    highlight_doc["videoSrc"] = json!(alternate_spelling(
        &highlight,
        &std::path::MAIN_SEPARATOR.to_string()
    ));
    let highlight_row = game(NEW, json!([highlight_doc]));
    let mixed = json!([
        record_row,
        game(
            NEW,
            json!([highlight_doc, invalid_video, directory_spelling])
        ),
        game(EXTRA, Value::Null),
        game("not-a-match-id", json!([])),
    ]);
    assert_eq!(
        commit(&mut t.db, "mixed", mixed),
        Ok(Outcome::Partial {
            matches: 2,
            skipped_matches: 1,
            skipped_video_lists: 1,
            skipped_videos: 2,
            conflicts: 0,
        })
    );
    assert_eq!(full(&t.db), (indexed_token("initial"), 1));
    assert_eq!(
        checkpoint(&t.db, INDEX, "mixed"),
        Ok(Some(Outcome::KnownPartial(2)))
    );
    assert_eq!(checkpoint(&t.db, INDEX, "initial"), Ok(None));
    assert_eq!(checkpoint(&t.db, INDEX, "newer"), Ok(None));
    assert_eq!(
        ownership(&t.db, &old),
        Some((format!("lol:{ACCT}"), OLD.into()))
    );
    assert_eq!(ownership(&t.db, &broken), None);
    assert_eq!(
        verified_kda(&match_meta(&t.db, EXTRA).unwrap()),
        Some([0, 3, 12])
    );
    assert_group(&mut t, &record, &highlight);

    assert_eq!(
        commit(&mut t.db, "repaired", json!([record_row, highlight_row])),
        Ok(Outcome::Complete)
    );
    assert_eq!(full(&t.db), (indexed_token("repaired"), 1));
    assert_eq!(
        checkpoint(&t.db, INDEX, "repaired"),
        Ok(Some(Outcome::Unchanged))
    );
    assert!(ownership(&t.db, &old).is_none());
    assert!(match_meta(&t.db, EXTRA).is_none());
    assert!(old.is_file(), "pruning only affects the local index");
    assert_group(&mut t, &record, &highlight);
}

#[test]
fn invalid_outer_document_empty_write_in_progress_and_database_error_do_not_commit() {
    let mut t = test();
    let old = video(&t, ACCT, OLD, CLIP);
    let new = video(&t, ACCT, NEW, CLIP);
    let previous = game(OLD, json!([clip(OLD, &old)]));
    let replacement = game(NEW, json!([clip(NEW, &new)]));
    assert_eq!(
        commit(&mut t.db, "initial", json!([previous])),
        Ok(Outcome::Complete)
    );
    let id_marker = format!("lol-display:{ACCT}/{OLD}");
    t.db.execute(
        "INSERT INTO scan_state VALUES(?1,'sidecar-fingerprint',0)",
        [&id_marker],
    )
    .unwrap();

    for input in [b"[{\"gameInfo\":".as_slice(), b"{\"videos\":[]}"] {
        assert_eq!(
            apply(&mut t.db, INDEX, ACCT, "bad", input.to_vec(), || true),
            Err(Stage::Json)
        );
    }
    assert_eq!(
        commit(
            &mut t.db,
            "unsupported",
            json!([{"gameInfo":{"matches_id":NEW,"stats":null}}])
        ),
        Err(Stage::NoMatches)
    );
    assert_eq!(commit(&mut t.db, "empty", json!([])), Err(Stage::Empty));
    let document = serde_json::to_vec(&json!([replacement])).unwrap();
    assert_eq!(
        apply(&mut t.db, INDEX, ACCT, "moving", document.clone(), || false),
        Err(Stage::Changed)
    );
    t.db.execute_batch(
        "CREATE TRIGGER test_write_failure BEFORE INSERT ON events
        BEGIN SELECT RAISE(ABORT,'synthetic database write failure'); END;",
    )
    .unwrap();
    assert_eq!(
        apply(&mut t.db, INDEX, ACCT, "store-error", document, || true),
        Err(Stage::Database)
    );
    assert_eq!(full(&t.db), (indexed_token("initial"), 1));
    assert_eq!(match_meta(&t.db, NEW), None);
    assert_eq!(ownership(&t.db, &new), None);
    assert_eq!(
        ownership(&t.db, &old),
        Some((format!("lol:{ACCT}"), OLD.into()))
    );
    assert_eq!(
        t.db.query_row(
            "SELECT count(*) FROM events WHERE key=?1",
            [file_key(&old)],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        t.db.query_row(
            "SELECT fingerprint FROM scan_state WHERE source=?1",
            [&id_marker],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "sidecar-fingerprint"
    );
    assert_eq!(checkpoint(&t.db, INDEX, "moving"), Ok(None));
    assert_eq!(checkpoint(&t.db, INDEX, "store-error"), Ok(None));
    let mut fresh = test();
    assert_eq!(
        commit(&mut fresh.db, "fresh-empty", json!([])),
        Ok(Outcome::Complete)
    );
    assert_eq!(full(&fresh.db), (indexed_token("fresh-empty"), 0));
}

#[test]
fn duplicate_and_conflicting_matches_and_paths_never_steal_an_existing_link() {
    let mut t = test();
    let previous = video(&t, ACCT, "record", "record20260101-010000.mp4");
    let ambiguous = video(&t, ACCT, "record", "record20260101-020000.mp4");
    let foreign = video(&t, ACCT, NEW, CLIP_2);
    let good = video(&t, ACCT, NEW, CLIP);
    let conflicting_mid = video(&t, ACCT, FOURTH, CLIP);
    let orphan = video(&t, ACCT, EXTRA, CLIP);
    let legacy_occupied = video(&t, ACCT, EXTRA, CLIP_2);
    let odd_spelling =
        alternate_spelling(&legacy_occupied, &format!(".{}", std::path::MAIN_SEPARATOR));
    let old_alias_key = file_key(Path::new(&odd_spelling));
    assert_ne!(old_alias_key, file_key(&legacy_occupied));
    assert_eq!(
        commit(
            &mut t.db,
            "initial",
            json!([game(OLD, json!([clip(OLD, &previous)]))])
        ),
        Ok(Outcome::Complete)
    );
    t.db.execute(
        "INSERT INTO official VALUES(?1,?2,?3,'','',1,'{}',0)",
        params![file_key(&foreign), format!("lol:{OTHER}"), NEW],
    )
    .unwrap();
    t.db.execute(
        "INSERT INTO official VALUES(?1,?2,?3,'','',1,'{}',0)",
        params![old_alias_key, format!("lol:{OTHER}"), EXTRA],
    )
    .unwrap();
    t.db.execute(
        "INSERT INTO events VALUES(?1,?2,1000,'kill')",
        params![file_key(&orphan), format!("lol:{OTHER}")],
    )
    .unwrap();
    let mut alternative_path = clip(EXTRA, &ambiguous);
    alternative_path["videoSrc"] = json!(alternate_spelling(
        &ambiguous,
        &format!(
            ".{}{}",
            std::path::MAIN_SEPARATOR,
            std::path::MAIN_SEPARATOR
        )
    ));
    assert_ne!(
        file_key(Path::new(alternative_path["videoSrc"].as_str().unwrap())),
        file_key(&ambiguous)
    );
    let mut contradictory = game(FOURTH, json!([]));
    contradictory["gameInfo"]["stats"]["kills"] = json!(19);
    let mut bad_local_path = clip(NEW, &good);
    bad_local_path["videoSrc"] = json!(good.parent().unwrap().join("..").join(CLIP_2));
    let good_row = game(NEW, json!([clip(NEW, &good)]));
    assert_eq!(
        commit(
            &mut t.db,
            "conflict",
            json!([
                good_row,
                good_row,
                game(
                    NEW,
                    json!([
                        clip(NEW, &previous),
                        clip(NEW, &ambiguous),
                        clip(NEW, &foreign),
                        bad_local_path
                    ])
                ),
                game(
                    EXTRA,
                    json!([
                        alternative_path,
                        clip(EXTRA, &orphan),
                        clip(EXTRA, &legacy_occupied)
                    ])
                ),
                game(FOURTH, json!([clip(FOURTH, &conflicting_mid)])),
                contradictory,
            ])
        ),
        Ok(Outcome::Partial {
            matches: 2,
            skipped_matches: 1,
            skipped_video_lists: 0,
            skipped_videos: 1,
            conflicts: 5,
        })
    );
    assert_eq!(
        ownership(&t.db, &foreign),
        Some((format!("lol:{OTHER}"), NEW.into()))
    );
    assert_eq!(
        ownership(&t.db, &previous),
        Some((format!("lol:{ACCT}"), OLD.into()))
    );
    assert_eq!(
        ownership(&t.db, &good),
        Some((format!("lol:{ACCT}"), NEW.into()))
    );
    assert_eq!(ownership(&t.db, &ambiguous), None);
    assert_eq!(ownership(&t.db, &orphan), None);
    assert_eq!(ownership(&t.db, &legacy_occupied), None);
    assert_eq!(
        ownership(&t.db, Path::new(&odd_spelling)),
        Some((format!("lol:{OTHER}"), EXTRA.into()))
    );
    assert_eq!(ownership(&t.db, &conflicting_mid), None);
    assert_eq!(match_meta(&t.db, FOURTH), None);
}

#[test]
fn partial_refresh_keeps_existing_metadata_and_old_marks_only_for_the_same_file() {
    let mut t = test();
    let h = video(&t, ACCT, NEW, CLIP);
    let mut previous_clip = clip(NEW, &h);
    let poster = h.with_extension("jpeg");
    previous_clip["videoPoster"] = json!(poster);
    assert_eq!(
        commit(
            &mut t.db,
            "original",
            json!([game(NEW, json!([previous_clip]))])
        ),
        Ok(Outcome::Complete)
    );
    t.db.execute(
        "UPDATE matches SET meta=json_set(meta,'$.skinId',134006) WHERE mid=?1",
        [NEW],
    )
    .unwrap();
    let prior_meta = match_meta(&t.db, NEW).unwrap();
    let state = format!("lol-display:{ACCT}/{NEW}");
    t.db.execute("INSERT INTO scan_state VALUES(?1,'historical',0)", [&state])
        .unwrap();
    let key = file_key(&h);
    let marks = |db: &Connection| -> Vec<i64> {
        db.prepare("SELECT ms FROM events WHERE key=?1 ORDER BY ms")
            .unwrap()
            .query_map([&key], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    let mut thin_clip = clip(NEW, &h);
    thin_clip["highLightName"] = Value::Null;
    thin_clip["fps"] = Value::Null;
    thin_clip["clips"] = json!([]);
    let mut thin_match = game(NEW, json!([thin_clip]));
    thin_match["gameInfo"]["stats"] = json!({"kills":0});
    thin_match["gameInfo"]["queue_id"] = Value::Null;
    thin_match["gameInfo"]["map_name"] = Value::Null;
    thin_match["gameInfo"]["matches_time"] = Value::Null;
    let malformed = json!({"gameInfo":{}});
    assert!(matches!(
        commit(
            &mut t.db,
            "partial-unchanged-file",
            json!([malformed, thin_match])
        ),
        Ok(Outcome::Partial { matches: 1, .. })
    ));
    assert_eq!(full(&t.db), (indexed_token("original"), 1));
    assert_eq!(match_meta(&t.db, NEW), Some(prior_meta.clone()));
    assert_eq!(marks(&t.db), vec![1000]);
    assert_eq!(
        t.db.query_row("SELECT poster FROM official WHERE key=?1", [&key], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        poster.to_string_lossy()
    );
    assert_eq!(
        t.db.query_row(
            "SELECT fingerprint FROM scan_state WHERE source=?1",
            [&state],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "historical"
    );

    let mut new_bytes = fs::read(&h).unwrap(); // This is the synthetic fixture.
    new_bytes.push(0);
    fs::write(&h, &new_bytes).unwrap();
    let mut new_clip = clip(NEW, &h);
    new_clip["clips"][0]["events"][0]["anchors"][0]["time"] = json!(2400);
    thin_match["videos"] = json!([new_clip]);
    assert!(matches!(
        commit(
            &mut t.db,
            "partial-new-file",
            json!([malformed, thin_match])
        ),
        Ok(Outcome::Partial { matches: 1, .. })
    ));
    assert_eq!(match_meta(&t.db, NEW), Some(prior_meta));
    assert_eq!(
        marks(&t.db),
        vec![2400],
        "the old timestamps belong to a different-sized file"
    );
    assert_eq!(
        t.db.query_row("SELECT size FROM official WHERE key=?1", [&key], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        new_bytes.len()
    );
}

#[test]
fn incomplete_stats_do_not_wipe_prior_compatible_verification_or_fabricate_a_score() {
    let mut t = test();
    assert_eq!(
        commit(&mut t.db, "initial", json!([game(NEW, json!([]))])),
        Ok(Outcome::Complete)
    );
    let mut newer = game(NEW, json!([]));
    newer["gameInfo"]["stats"]["deaths"] = Value::Null;
    assert_eq!(
        commit(&mut t.db, "incomplete", json!([newer])),
        Ok(Outcome::Complete)
    );
    assert_eq!(
        verified_kda(&match_meta(&t.db, NEW).unwrap()),
        Some([0, 3, 12])
    );
    newer["gameInfo"]["stats"]["kills"] = json!(18);
    assert_eq!(
        commit(&mut t.db, "changed-score", json!([newer])),
        Ok(Outcome::Complete)
    );
    let unverified = match_meta(&t.db, NEW).unwrap();
    assert_eq!(unverified["kills"], 18);
    assert_eq!(unverified["deaths"], Value::Null);
    assert_eq!(verified_kda(&unverified), None);
}

fn history(db: &Connection, account: &str, mid: &str, verified: bool) {
    db.execute(
        "INSERT INTO lol_history VALUES(?1,?2,'synthetic',
        ?3)",
        params![
            account,
            mid,
            json!({"hero":"来自历史的合成英雄", "historical":verified}).to_string()
        ],
    )
    .unwrap();
}

#[test]
fn stats_backfill_is_read_only_and_requires_validated_account_and_exact_match_id() {
    let mut t = test();
    let proved = video(&t, ACCT, NEW, CLIP);
    let foreign = video(&t, OTHER, NEW, CLIP);
    let no_history = video(&t, ACCT, EXTRA, CLIP);
    let not_verified = video(&t, ACCT, FOURTH, CLIP);
    let different_size = video(&t, ACCT, NEW, CLIP_2);
    let legacy_current = video(&t, ACCT, NEW, "00000000000000000000000000000003.mp4");
    let legacy_separator = video(&t, ACCT, NEW, "00000000000000000000000000000004.mp4");
    let legacy_observed_video = video(&t, ACCT, NEW, "00000000000000000000000000000005.mp4");
    let mut inaccurate = clip(NEW, &different_size);
    inaccurate["videoSize"] = json!(inaccurate["videoSize"].as_i64().unwrap() + 1);
    assert_eq!(
        commit(
            &mut t.db,
            "fresh",
            json!([
                game(NEW, json!([inaccurate])),
                game(EXTRA, json!([])),
                game(FOURTH, json!([])),
            ])
        ),
        Ok(Outcome::Complete)
    );
    history(&t.db, ACCT, NEW, true);
    history(&t.db, OTHER, NEW, true);
    history(&t.db, ACCT, FOURTH, false);
    scan(&mut t.db, &t.env).unwrap();
    let sep = std::path::MAIN_SEPARATOR;
    for alias in [
        format!("{}{sep}.", legacy_current.display()),
        format!("{}{sep}", legacy_separator.display()),
    ] {
        // An old binding may still occupy the lexical equivalent of this
        // path, even though its raw key can't join with the observed video.
        t.db.execute(
            "INSERT INTO official VALUES(?1,?2,?3,'','',1,'{}',0)",
            params![file_key(Path::new(&alias)), format!("lol:{OTHER}"), EXTRA],
        )
        .unwrap();
    }
    let alias = alternate_spelling(&legacy_observed_video, &format!(".{sep}"));
    t.db.execute(
        "UPDATE videos SET key=?1 WHERE key=?2",
        params![
            file_key(Path::new(&alias)),
            file_key(&legacy_observed_video)
        ],
    )
    .unwrap();

    let lib = list_library(&t.db).unwrap();
    let rows = lib["items"].as_array().unwrap();
    let item = |p: &Path| rows.iter().find(|v| v["path"] == json!(p)).unwrap();
    assert_eq!(verified_kda(item(&proved)), Some([0, 3, 12]));
    assert_eq!(item(&proved)["hero"], "来自历史的合成英雄");
    assert_eq!(item(&proved)["match"], NEW);
    assert_eq!(item(&proved)["linked"], false);
    assert!(ownership(&t.db, &proved).is_none());
    for path in [
        foreign,
        no_history,
        not_verified,
        different_size,
        legacy_current,
        legacy_separator,
        legacy_observed_video,
    ] {
        assert_eq!(item(&path)["linked"], false);
        assert_eq!(verified_kda(item(&path)), None);
    }
}

#[test]
fn only_the_confirmed_official_account_can_supply_playback_markers() {
    let mut t = test();
    let h = video(&t, ACCT, NEW, CLIP);
    assert_eq!(
        commit(
            &mut t.db,
            "markers",
            json!([game(NEW, json!([clip(NEW, &h)]))])
        ),
        Ok(Outcome::Complete)
    );
    scan(&mut t.db, &t.env).unwrap();
    let key = file_key(&h);
    let id: i64 =
        t.db.query_row("SELECT id FROM videos WHERE key=?1", [&key], |r| r.get(0))
            .unwrap();
    t.db.execute(
        "INSERT INTO events VALUES(?1,?2,1400,'kill')",
        params![key, format!("lol:{OTHER}")],
    )
    .unwrap();
    t.db.execute(
        "INSERT INTO events VALUES(?1,?2,2800,'double')",
        params![key, format!("lol:{ACCT}")],
    )
    .unwrap();
    assert_eq!(
        library_markers(&t.db, id).unwrap(),
        json!([{"ms":1000,"type":"kill"},{"ms":2800,"type":"double"}])
    );
}
