//! Match official Tencent assets to known local game identities.
use serde::Deserialize;
use std::collections::HashMap;

const CDN: &str = "https://game.gtimg.cn";
const CENTER: &str = "https://game.gtimg.cn/images/lol/act/img/center/";
const ICON: &str = "https://game.gtimg.cn/images/lol/act/img/skin/small_";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Skin {
    skin_id: String,
    // An invalid label must never invalidate a usable image record.
    #[serde(default)]
    name: serde_json::Value,
    hero_id: String,
    chromas: String,
    #[serde(default)]
    chromas_belong_id: String,
    #[serde(default)]
    is_base: String,
    #[serde(default)]
    center_img: String,
    #[serde(default)]
    icon_img: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hero { hero_id: String }

#[derive(Deserialize)]
struct Manifest { hero: Hero, skins: Vec<Skin> }

pub(super) struct SkinIndex(HashMap<i64,Skin>);

pub(super) fn metadata_url(champion: i64) -> String {
    format!("{CDN}/images/lol/act/img/js/hero/{champion}.js")
}

fn numeric_id(s: &str) -> Option<i64> {
    let n = s.parse::<i64>().ok()?;
    (n > 0 && n.to_string() == s).then_some(n)
}

fn allowed_file<'a>(url: &'a str, prefix: &str) -> Option<&'a str> {
    let (stem, ext) = url.strip_prefix(prefix)?.rsplit_once('.')?;
    (!stem.is_empty() && stem.len() <= 120
        && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && matches!(ext, "jpg" | "jpeg" | "png" | "webp")).then_some(url)
}

impl SkinIndex {
    pub(super) fn parse(bytes: &[u8], champion: i64) -> anyhow::Result<Self> {
        let Manifest{hero, skins} = serde_json::from_slice(bytes)?;
        anyhow::ensure!(numeric_id(&hero.hero_id) == Some(champion), "wrong Tencent champion");
        let mut index = HashMap::new();
        for skin in skins {
            if let Some(id) = numeric_id(&skin.skin_id).filter(|id| id / 1000 == champion) {
                if numeric_id(&skin.hero_id) == Some(champion) {
                    anyhow::ensure!(index.insert(id, skin).is_none(), "duplicate Tencent skin ID");
                }
            }
        }
        anyhow::ensure!(!index.is_empty(), "no Tencent skins");
        Ok(Self(index))
    }
    fn base(&self) -> Option<(&i64, &Skin)> {
        let mut bases = self.0.iter().filter(|(_, skin)| skin.is_base == "1" && skin.chromas == "0");
        let base = bases.next()?;
        bases.next().is_none().then_some(base)
    }
    pub(super) fn avatar(&self) -> Option<&str> {
        allowed_file(&self.base()?.1.icon_img, ICON)
    }
    pub(super) fn label(&self, id: i64) -> Option<&str> {
        let (parent, _) = self.target(Some(id))?;
        let skin = self.0.get(&id)?;
        if id % 1000 == 0 || skin.is_base == "1" { return None; }
        let exact = super::skin_labels::chinese_label(&skin.name);
        exact.or_else(|| self.0.get(&parent).filter(|s| s.is_base != "1")
            .and_then(|s| super::skin_labels::chinese_label(&s.name)))
    }
    pub(super) fn target(&self, requested: Option<i64>) -> Option<(i64, Option<&str>)> {
        let id = requested.or_else(|| self.base().map(|(id, _)| *id))?;
        let skin = self.0.get(&id)?;
        let parent = if skin.chromas == "1" { numeric_id(&skin.chromas_belong_id)? } else { id };
        let skin = self.0.get(&parent)?;
        (skin.chromas == "0").then(|| (parent, allowed_file(&skin.center_img, CENTER)))
    }
}

fn val_id(slug: &str) -> Option<usize> {
    ["breach","jett","raze","omen","brimstone","phoenix","sage","sova","viper","cypher",
     "reyna","killjoy","skye","yoru","astra","kay-o","chamber","neon","fade","harbor",
     "gekko","deadlock","iso","clove","vyse","tejo","waylay","veto","miks","hush"]
       .iter().position(|name| *name == slug).map(|i| i + 1)
}
pub(super) fn val_poster(slug: &str) -> Option<String> {
    Some(format!("{CDN}/images/val/agamezlk/bigpic/{:02}.png", val_id(slug)?))
}
pub(super) fn val_avatar(slug: &str) -> Option<String> {
    Some(format!("{CDN}/images/val/agamezlk/headicon/{:02}.png", val_id(slug)?))
}
pub(super) fn val_map(asset: &str, key: Option<&str>) -> Option<String> {
    let slug = match asset {
        "bind"|"haven"|"split"|"ascent"|"icebox"|"breeze"|"fracture"|"pearl"|"lotus"|
        "piazza"|"district"|"kasbah"|"sunset"|"drift"|"abyss"|"glitch"|"corrode"|"summit" => asset,
        "skirmish" => match key? {
            "val-map-page-skirmish-a" => "skirmish_a",
            "val-map-page-skirmish-b" => "skirmish_b",
            "val-map-page-skirmish-c" => "skirmish_c",
            _ => return None,
        },
        _ => return None,
    };
    Some(format!("{CDN}/images/val/agamezlk/map/{slug}/cover.PNG"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn verified_labels_do_not_depend_on_available_art() {
        let bytes = serde_json::to_vec(&json!({"hero":{"heroId":"777"}, "skins":[
            {"skinId":"777000","heroId":"777","chromas":"0","isBase":"1","name":"封魔剑魂"},
            {"skinId":"777035","heroId":"777","chromas":"0","name":"墨之影武者 永恩"},
            {"skinId":"777044","heroId":"777","chromas":"1","chromasBelongId":"777035","name":"墨之影武者 永恩 灵墨刻影"},
            {"skinId":"777045","heroId":"777","chromas":"1","chromasBelongId":"777035","name":100},
            {"skinId":"777046","heroId":"777","chromas":"1","chromasBelongId":"778001","name":"错误"},
            {"skinId":"777047","heroId":"777","chromas":"0","name":"777047"}
        ]})).unwrap();
        let index = SkinIndex::parse(&bytes,777).unwrap();
        assert_eq!(index.label(777000), None);
        assert_eq!(index.label(777035), Some("墨之影武者 永恩"));
        assert_eq!(index.label(777044), Some("墨之影武者 永恩 灵墨刻影"));
        assert_eq!(index.label(777045), index.label(777035));
        for id in [777046,777047,777048,778044] { assert_eq!(index.label(id),None); }
        assert_eq!(index.target(Some(777044)), Some((777035,None)));
    }

    #[test]
    fn matches_exact_skin_and_only_local_nonchroma_parent() {
        let center = format!("{CENTER}inkshadow.jpg");
        let icon = format!("{ICON}default.jpg");
        let data = json!({"hero":{"heroId":"777"},"skins":[
            {"skinId":"777035","heroId":"777","chromas":"0","centerImg":center},
            {"skinId":"777044","heroId":"777","chromas":"1","chromasBelongId":"777035"},
            {"skinId":"777000","heroId":"777","chromas":"0","isBase":"1","iconImg":icon},
            {"skinId":"777045","heroId":"777","chromas":"1","chromasBelongId":"777044"},
            {"skinId":"777046","heroId":"777","chromas":"1","chromasBelongId":"778035"},
            {"skinId":"778035","heroId":"778","chromas":"0","centerImg":center},
            {"skinId":"777047","heroId":"777","chromas":"0","centerImg":"https://evil.example/a.jpg"},
        ]});
        let payload = serde_json::to_vec(&data).unwrap();
        assert!(SkinIndex::parse(&payload,778).is_err());
        let index = SkinIndex::parse(&payload,777).unwrap();
        assert_eq!(index.target(Some(777044)), Some((777035, Some(center.as_str()))));
        assert_eq!(index.target(Some(777035)), Some((777035, Some(center.as_str()))));
        assert_eq!(index.avatar(), Some(icon.as_str()));
        assert_eq!(index.target(None), Some((777000,None)));
        assert_eq!(index.target(Some(777047)), Some((777047,None)));
        for id in [777045,777046,777048,778035] { assert!(index.target(Some(id)).is_none()); }
    }

    #[test]
    fn allows_only_known_val_assets_without_conflating_images() {
        assert!(val_poster("jett").unwrap().ends_with("bigpic/02.png"));
        assert!(val_avatar("jett").unwrap().ends_with("headicon/02.png"));
        assert!(val_avatar("hush").unwrap().ends_with("headicon/30.png"));
        assert!(val_avatar("../../").is_none());
        assert!(val_map("summit", None).unwrap().ends_with("summit/cover.PNG"));
        assert!(val_map("abyss", None).unwrap().ends_with("abyss/cover.PNG"));
        assert!(val_map("skirmish", Some("val-map-page-skirmish-c")).unwrap().ends_with("skirmish_c/cover.PNG"));
        assert!(val_map("skirmish", Some("val-map-page-skirmish-d")).is_none());
    }
}
