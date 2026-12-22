use moment::{open, scan_progress, Environment};
use std::{cell::RefCell, fs};
use tempfile::tempdir;
#[test]
fn phases_and_source_failures_are_distinct_from_recording_totals() {
    let root=tempdir().unwrap();
    let env=Environment { profile:root.path().into(), videos:root.path().join("videos"),
        roaming:root.path().join("roaming"), drives:vec![] };
    let mut db=open(&root.path().join("index")).unwrap();
    let phases=RefCell::new(Vec::new());
    let first=scan_progress(&mut db,&env,|phase| phases.borrow_mut().push(phase)).unwrap();
    assert_eq!(*phases.borrow(),[1,2,3,4,5]);
    assert!(first.lol_index.unavailable && first.val_index.unavailable);
    let index=env.roaming.join("icreate-pc-lol/wonderfulDb");fs::create_dir_all(&index).unwrap();
    fs::write(index.join("1234567"),b"[not a game index]").unwrap();
    let second=scan_progress(&mut db,&env,|_|()).unwrap();
    assert!(!second.lol_index.unavailable);
    assert_eq!((second.lol_index.checked,second.lol_index.rejected,second.lol_index.updated),(1,1,0));
    assert_eq!(second.total,0); assert!(!second.lol_index.reasons.is_empty());
    assert!(second.lol_index.reasons.iter().all(|r| !r.contains("1234567") && !r.contains('/')));
}
