//! Preview-only simplified Chinese labels. An ID is never a display name.
use super::{ArtworkCache, CDRAGON, CHAMPION_BASES, capped};
use serde_json::Value;
use std::collections::HashMap;

pub(super) fn chinese_label(value: &Value) -> Option<&str> {
    let name = value.as_str()?.trim();
    (name.chars().count() <= 96 && !name.chars().any(char::is_control)
        && name.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c))).then_some(name)
}

fn zh_index(data: &[u8], champion: i64) -> anyhow::Result<HashMap<i64, String>> {
    let root: Value = serde_json::from_slice(data)?;
    anyhow::ensure!(root["id"].as_i64() == Some(champion), "wrong localized champion");
    let mut labels = HashMap::new();
    let mut seen = std::collections::HashSet::new();
    let valid = |v: &Value| v.as_i64().filter(|n| *n / 1000 == champion && *n % 1000 != 0);
    for skin in root["skins"].as_array().ok_or_else(|| anyhow::anyhow!("missing skins"))? {
        let Some(parent) = skin["id"].as_i64().filter(|id| *id / 1000 == champion) else { continue };
        anyhow::ensure!(seen.insert(parent), "duplicate skin");
        let base_name = (parent % 1000 != 0 && skin["isBase"].as_bool() != Some(true))
            .then(|| chinese_label(&skin["name"])).flatten();
        if let Some(name) = base_name { labels.insert(parent, name.into()); }
        for chroma in skin["chromas"].as_array().into_iter().flatten() {
            let Some(id) = valid(&chroma["id"]) else { continue };
            anyhow::ensure!(seen.insert(id), "duplicate chroma");
            if let Some(name) = chinese_label(&chroma["name"]).or(base_name) {
                labels.insert(id, name.into());
            }
        }
    }
    Ok(labels)
}

impl ArtworkCache {
    pub fn preview_skin_label(&self, id: i64, local_only: bool) -> Option<String> {
        let champion = id / 1000;
        if !(1000..1_000_000_000).contains(&id) || id % 1000 == 0 || !CHAMPION_BASES.contains_key(&champion) { return None; }
        if let Some(name) = self.tencent_skins.ready(champion).and_then(|s| s.label(id).map(str::to_owned)) {
            return Some(name);
        }
        if let Some(name) = self.zh_labels.ready(champion).and_then(|s| s.get(&id).cloned()) { return Some(name); }
        if local_only { return None; }
        // The same in-flight per-champion manifest serves both artwork and names.
        if let Some(name) = self.tencent_skin_index(champion, &|_,_,_|{}).ok().and_then(|s| s.label(id).map(str::to_owned)) {
            return Some(name);
        }
        self.zh_labels.load(champion, || {
            let path = format!("{CDRAGON}/plugins/rcp-be-lol-game-data/global/zh_cn/v1/champions/{champion}.json");
            let Some(response) = self.public_response(&path)? else { return Ok(None) };
            Ok(Some(zh_index(&capped(response.into_reader(), 1_000_000)?, champion)?))
        }).ok().flatten().and_then(|s| s.get(&id).cloned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn exact_localized_child_or_verified_localized_parent_only() {
        let mut d = json!({"id":266,"skins":[{"id":266000,"isBase":true,"name":"暗裔剑魔"},
            {"id":266033,"name":"海魔至尊 亚托克斯","chromas":[
                {"id":266034,"name":"海魔至尊 亚托克斯 威慑嘶吼"},
                {"id":266035,"name":"266035"},{"id":777044,"name":"错误"}]}]});
        let idx = zh_index(&serde_json::to_vec(&d).unwrap(),266).unwrap();
        assert_eq!(idx.get(&266033), idx.get(&266035));
        assert_eq!(idx[&266034], "海魔至尊 亚托克斯 威慑嘶吼");
        assert!(!idx.contains_key(&266000) && !idx.contains_key(&777044) && !idx.contains_key(&266032));
        assert!(zh_index(&serde_json::to_vec(&d).unwrap(),777).is_err());
        d["skins"][1]["chromas"][0]["id"] = json!(266033);
        assert!(zh_index(&serde_json::to_vec(&d).unwrap(),266).is_err());
    }
}
