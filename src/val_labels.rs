//! Compare only aliases that our checked-in catalog assigns to exactly one
//! asset. This is evidence equivalence, not an attempt to guess a match or agent.
use serde_json::Value;
use std::{collections::HashMap, sync::LazyLock};
type Aliases = HashMap<String, Option<String>>;
struct Catalog {
    hero: Aliases,
    map: Aliases,
}
fn add(map: &mut Aliases, name: &str, id: &str) {
    let slot = map
        .entry(name.trim().to_ascii_lowercase())
        .or_insert_with(|| Some(id.to_owned()));
    if slot.as_deref() != Some(id) {
        *slot = None
    }
}
static LABELS: LazyLock<Catalog> = LazyLock::new(|| {
    let mut c = Catalog {
        hero: Aliases::new(),
        map: Aliases::new(),
    };
    if let Ok(v) = serde_json::from_str::<Value>(include_str!("../ui/val-art.json")) {
        if let Some(agents) = v["portrait"].as_object() {
            for (name, asset) in agents {
                if let Some(id) = asset
                    .as_str()
                    .filter(|s| s.starts_with("/game-art/val/agent-") && s.ends_with(".webp"))
                {
                    add(&mut c.hero, name, id)
                }
            }
        }
    }
    if let Ok(v) = serde_json::from_str::<Value>(include_str!("../ui/valorant-map-online.json")) {
        if let Some(maps) = v["maps"].as_object() {
            for (id, details) in maps {
                if let Some(names) = details["aliases"].as_array() {
                    for name in names.iter().filter_map(Value::as_str) {
                        add(&mut c.map, name, id)
                    }
                }
            }
        }
    }
    c
});
pub(crate) fn equivalent(key: &str, a: &Value, b: &Value) -> bool {
    if a == b {
        return true;
    }
    let (Some(a), Some(b)) = (a.as_str(), b.as_str()) else {
        return false;
    };
    let (a, b) = (a.trim().to_ascii_lowercase(), b.trim().to_ascii_lowercase());
    let table = match key {
        "hero" => &LABELS.hero,
        "map" => &LABELS.map,
        "mode" => {
            return matches!(a.as_str(), "competitive" | "竞技模式" | "竞技")
                && matches!(b.as_str(), "competitive" | "竞技模式" | "竞技")
        }
        _ => return false,
    };
    table
        .get(&a)
        .and_then(Option::as_ref)
        .zip(table.get(&b).and_then(Option::as_ref))
        .is_some_and(|(x, y)| x == y)
}
#[test]
fn aliases_are_not_match_evidence_or_fuzzy_names() {
    use serde_json::json;
    for (k, a, b) in [
        ("hero", "Hush", "遐思"),
        ("hero", "Sage", "贤者"),
        ("map", "Jam", "莲华古城"),
        ("mode", "competitive", "竞技模式"),
    ] {
        assert!(equivalent(k, &json!(a), &json!(b)))
    }
    assert!(!equivalent("hero", &json!("Sage"), &json!("Jett")));
    assert!(!equivalent(
        "hero",
        &json!("UnlistedAgent"),
        &json!("unlistedagent")
    ));
    assert!(!equivalent("hero", &json!("Jam"), &json!("莲华古城")));
}
