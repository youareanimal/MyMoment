#!/usr/bin/env python3
"""Index only match art in Riot's documented versioned Public Content Catalog.

Usage: python scripts/index-valorant-art.py <Riot ZIP> <output JSON>
No images are written or included in the project. Inspect diffs on updates.
"""
import hashlib
import json
import re
import struct
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

source, output = map(Path, sys.argv[1:])
with ZipFile(source) as archive, source.open("rb") as raw:
    data = json.loads(archive.read("PublicContentCatalog.json"))
    assets, aliases = {}, {"portrait": {}, "splash": {}, "map": {}}
    for field, folder, variants in (
        ("characters", "Characters", (("portrait", "_small"), ("splash", "_full"))),
        ("maps", "Maps", (("map", "_splash"),)),
    ):
        for entry in data[field]:
            ident = entry["id"].upper()
            # Duplicate tutorial Sova (no full art); prefer the playable agent.
            if ident == "DED3520F-4264-BFED-162D-B080E2ABCCF9":
                continue
            assert re.fullmatch(r"[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}", ident)
            for kind, suffix in variants:
                path = f"{folder}/{ident}{suffix}.png"
                if path not in archive.NameToInfo:
                    continue
                info = archive.getinfo(path)
                assert info.compress_type in {ZIP_STORED, ZIP_DEFLATED}
                assert 0 < info.compress_size <= 12_000_000 and 0 < info.file_size <= 12_000_000
                assert not info.flag_bits & 1
                raw.seek(info.header_offset)
                header = raw.read(30)
                assert header[:4] == b"PK\x03\x04"
                name_size, extra_size = struct.unpack_from("<HH", header, 26)
                assert raw.read(name_size).decode("utf-8") == path
                key = f"val-{kind}-{ident}"
                assets[key] = [
                    info.header_offset + 30 + name_size + extra_size,
                    info.compress_size,
                    info.file_size,
                    info.compress_type,
                    hashlib.sha256(archive.read(info)).hexdigest(),
                ]
                name = entry["name"]
                for label in (ident, name.get("defaultText"), *[
                    name.get("localizedByCulture", {}).get(locale)
                    for locale in ("zh-CN", "zh-TW", "en-US")
                ]):
                    if label:
                        old = aliases[kind].setdefault(label, key)
                        assert old == key, f"Ambiguous {kind}: {label}"
    output.write_text(json.dumps({
        "version": data["version"],
        "size": source.stat().st_size,
        "assets": assets,
        "aliases": aliases,
    }, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
