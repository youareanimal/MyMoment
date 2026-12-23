-- Only derived labels are reset by scan_core. Never clear/overwrite a failed media probe.
WITH metadata AS (
  SELECT v.id, v.game, coalesce(json_extract(m.meta,'$.hero'),'') AS hero,
         coalesce(json_extract(m.meta,'$.mode'),'') AS mode,
         coalesce(json_extract(m.meta,'$.map'),'') AS map,
         ((coalesce(v.account,'')='' OR (CASE WHEN v.game='lol' AND lower(substr(v.account,1,4))='lol:' THEN substr(v.account,5) ELSE v.account END)=(CASE WHEN v.game='lol' AND lower(substr(o.account,1,4))='lol:'
             THEN substr(o.account,5) ELSE o.account END) COLLATE NOCASE)
          AND (coalesce(v.mid,'')='' OR v.mid=o.mid COLLATE NOCASE)) AS consistent
  FROM videos v JOIN official o ON o.key=v.key AND o.size=v.size
  JOIN matches m ON m.account=o.account AND m.mid=o.mid
  WHERE v.issue=''
), facts AS (
  SELECT *,
    -- VAL practice and draft matches need not have a fixed agent. Use the specific
    -- map only when the mode is absent; it cannot override e.g. explicit competitive.
    (lower(trim(mode)) IN ('customgame','custom game','custom_game','自定义游戏')) OR (game='val' AND (
      lower(trim(mode)) IN ('shootingrange','靶场','abilitydraftarena','异变轮战','异变轮战模式')
      OR (trim(mode)='' AND lower(trim(map)) IN ('range','rangev2','靶场','abilitydraft','异变轮战'))
    )) AS special
  FROM metadata
), labels AS (
  SELECT id, CASE
    WHEN special AND NOT consistent THEN '对局资料冲突'
    WHEN game<>'val' AND (lower(mode)='shootingrange' OR lower(map)='rangev2') THEN '靶场'
    WHEN (map<>'' OR mode<>'') AND NOT special AND lower(CASE WHEN game='val' THEN trim(hero) ELSE hero END)
         IN ('','abilitydraftagent') THEN '无法识别名字'
  END AS label FROM facts
)
UPDATE videos SET issue=labels.label FROM labels
WHERE videos.id=labels.id AND labels.label IS NOT NULL;
