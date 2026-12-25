//! Explicit public pictures for League recording map slots only.
pub(super) fn source(key: &str) -> Option<&'static str> {
    Some(match key {
        "lol-map-picture-rift-scene" => "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/classic_sru/img/gameflow-background.jpg",
        "lol-map-picture-rift-north" => "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/classic_sru/img/map-north.png",
        "lol-map-picture-rift-south" => "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/classic_sru/img/map-south.png",
        "lol-map-picture-abyss-scene" => "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/aram/img/gameflow-background.jpg",
        "lol-map-picture-butcher-minimap" => "https://raw.communitydragon.org/latest/game/assets/maps/info/map12/2dlevelminimap_bilgewater2.png",
        "lol-map-picture-koeshin-minimap" => "https://raw.communitydragon.org/latest/game/assets/maps/info/map12/2dlevelminimap_bloom.png",
        "lol-map-picture-butcher-scene" => "https://cmsassets.rgpub.io/sanity/images/dsfx7636/news_live/5cc3b61f9e3d9fbfaae116218a50b9206e25d4be-1920x1080.jpg",
        "lol-map-picture-koeshin-scene" => "https://cmsassets.rgpub.io/sanity/images/dsfx7636/news_live/fa476a2372918290fe8476d4f58e239a3dc02a51-1920x1080.jpg",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{accepted, artwork_source, is_accepted, ArtworkCache, Fault, Reason, Source};
    use super::source;

    #[test]
    fn optional_images_use_only_fixed_keys_and_the_existing_lol_cache() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let key = "lol-map-picture-koeshin-scene";
        assert!(accepted(key));
        assert!(is_accepted(key));
        assert_eq!(artwork_source(source(key).unwrap()), Source::Riot);
        assert_eq!(artwork_source(source("lol-map-picture-rift-scene").unwrap()), Source::CommunityDragon);
        assert!(source(key)
            .unwrap()
            .ends_with("fa476a2372918290fe8476d4f58e239a3dc02a51-1920x1080.jpg"));
        for invalid in [
            "lol-map-picture-12",
            "lol-map-picture-rift-example.com",
            "lol-map-picture-koeshin-scene?https://example.org",
            "lol-map-picture-../etc",
        ] {
            assert!(!accepted(invalid));
            assert!(!is_accepted(invalid));
        }
        assert!(cache
            .get_with(key, false, |_| panic!("offline miss must not hit a server"))
            .is_none());
        let png = include_bytes!("fixtures/test-2px.png").to_vec();
        assert_eq!(
            cache.get_with(key, true, |_| Ok(Some(png.clone()))),
            Some(png.clone())
        );
        assert_eq!(cache.get_with(key, false, |_| unreachable!()), Some(png));
        assert!(home
            .path()
            .join("artwork-cache")
            .join("lol")
            .join(format!("{key}.img"))
            .is_file());
        assert!(!home.path().join("artwork-cache/val").exists());
    }

    #[test]
    fn unavailable_option_does_not_block_its_default_or_other_lol_art() {
        let home = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(home.path());
        let key = "lol-map-picture-rift-north";
        assert!(cache
            .get_with(key, true, |_| Err(Fault(Reason::Dns).into()))
            .is_none());
        assert!(cache.get_with(key, true, |_| unreachable!()).is_none());
        let jpeg = include_bytes!("fixtures/test-2px.jpeg.fixture").to_vec();
        assert_eq!(
            cache.get_with("lol-map-11", true, |_| Ok(Some(jpeg.clone()))),
            Some(jpeg.clone())
        );
        assert_eq!(
            cache.get_with("lol-portrait-Syndra", true, |_| Ok(Some(jpeg.clone()))),
            Some(jpeg)
        );
    }
}
