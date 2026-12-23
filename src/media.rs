//! Read the small ISO BMFF headers. Never stream the multi-GB mdat during a scan.
use anyhow::{bail, ensure, Context, Result};
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Command,
};
#[derive(Default, Debug)]
pub struct Info {
    pub duration: i64,
    pub width: u32,
    pub height: u32,
}
fn bytes<const N: usize>(f: &mut File, offset: u64) -> Result<[u8; N]> {
    f.seek(SeekFrom::Start(offset))?;
    let mut b = [0; N];
    f.read_exact(&mut b)?;
    Ok(b)
}
#[derive(Clone, Copy)]
struct Atom([u8; 4], u64, u64);
fn children(f: &mut File, Atom(_, mut at, end): Atom) -> Result<Vec<Atom>> {
    let mut out = Vec::new();
    while end.saturating_sub(at) >= 8 {
        ensure!(out.len() < 4096, "过多 MP4 数据块");
        let b = bytes::<8>(f, at)?;
        let n = u32::from_be_bytes(b[..4].try_into()?) as u64;
        let (len, head) = match n {
            0 => (end - at, 8),
            1 => (u64::from_be_bytes(bytes(f, at + 8)?), 16),
            _ => (n, 8),
        };
        ensure!(len >= head && len <= end - at, "MP4 数据块不完整");
        out.push(Atom(b[4..].try_into()?, at + head, at + len));
        at += len;
    }
    Ok(out)
}
fn find(list: &[Atom], tag: &[u8; 4]) -> Result<Atom> {
    list.iter()
        .find(|a| &a.0 == tag)
        .copied()
        .with_context(|| format!("缺少 {}", String::from_utf8_lossy(tag)))
}
// Compare a bounded ftyp payload and require a nonempty mdat. Do not load
// video contents or accept incorrectly classified/truncated atom tables.
fn repair_brand(path: &Path, missing: bool) -> Result<Vec<u8>> {
    let mut file = File::open(path)?;
    let total = file.metadata()?.len();
    let atoms = children(&mut file, Atom([0; 4], 0, total))?;
    let Atom(_, a, b) = find(&atoms, b"ftyp")?;
    ensure!((8..=4096).contains(&(b-a)), "MP4 容器标识无效");
    let Atom(_, a_mdat, b_mdat) = find(&atoms, b"mdat")?;
    ensure!(b_mdat > a_mdat, "缺少可恢复的视频数据");
    ensure!(atoms.iter().any(|a| &a.0 == b"moov") != missing,
        "录像的 moov 状态与预期不符");
    if !missing { probe(path)?; }
    file.seek(SeekFrom::Start(a))?;
    let mut brand = vec![0; (b-a) as usize];
    file.read_exact(&mut brand)?;
    Ok(brand)
}
pub(crate) fn missing_moov_brand(path: &Path) -> Result<Vec<u8>> {
    repair_brand(path, true)
}
pub(crate) fn healthy_mp4_brand(path: &Path) -> Result<Vec<u8>> {
    repair_brand(path, false)
}
pub fn probe(path: &Path) -> Result<Info> {
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
    {
        return external(path);
    }
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    let top = children(&mut f, Atom([0; 4], 0, size))?;
    find(&top, b"ftyp")?;
    find(&top, b"mdat")?;
    let moov = children(&mut f, find(&top, b"moov")?)?;
    let Atom(_, a, b) = find(&moov, b"mvhd")?;
    let version = bytes::<1>(&mut f, a)?[0];
    ensure!(
        version < 2 && b - a >= 20 + 12 * version as u64,
        "无效的时长头"
    );
    let t = a + 12 + 8 * version as u64;
    let scale = u32::from_be_bytes(bytes(&mut f, t)?) as u64;
    let ticks = if version == 1 {
        u64::from_be_bytes(bytes(&mut f, t + 4)?)
    } else {
        u32::from_be_bytes(bytes(&mut f, t + 4)?) as u64
    };
    ensure!(
        scale > 0 && ticks > 0 && ticks / scale < 86400 * 30,
        "无效的时长"
    );
    let duration = ((ticks * 1000 + scale / 2) / scale) as i64;
    for tr in moov.iter().filter(|a| &a.0 == b"trak") {
        let mut node = *tr;
        let mut video = false;
        for key in [b"mdia", b"minf", b"stbl", b"stsd"] {
            let ch = children(&mut f, node)?;
            if key == b"minf" {
                let h = find(&ch, b"hdlr")?;
                if bytes::<4>(&mut f, h.1 + 8)? != *b"vide" {
                    break;
                }
                video = true;
            }
            node = find(&ch, key)?;
        }
        if video && node.2 - node.1 >= 44 {
            let width = u16::from_be_bytes(bytes(&mut f, node.1 + 40)?) as u32;
            let height = u16::from_be_bytes(bytes(&mut f, node.1 + 42)?) as u32;
            ensure!(width > 0 && height > 0, "无效画面尺寸");
            return Ok(Info {
                duration,
                width,
                height,
            });
        }
    }
    bail!("没有视频轨道")
}
fn tool(name: &str) -> Result<Command> {
    let path = std::env::current_exe()?.with_file_name("tools").join(name);
    ensure!(path.is_file(), "应用缺少独立媒体工具 {name}");
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        "mov,matroska,webm",
    ]);
    Ok(cmd)
}
fn external(p: &Path) -> Result<Info> {
    let out = tool("ffprobe.exe")?
        .args([
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height:format=duration",
            "-of",
            "json",
            "-i",
        ])
        .arg(p)
        .output()?;
    ensure!(out.status.success(), "无法解析媒体");
    let data: Value = serde_json::from_slice(&out.stdout)?;
    let duration = (data["format"]["duration"]
        .as_str()
        .unwrap_or("0")
        .parse::<f64>()?
        * 1000.) as i64;
    let width = data["streams"][0]["width"].as_u64().unwrap_or(0) as u32;
    let height = data["streams"][0]["height"].as_u64().unwrap_or(0) as u32;
    ensure!(duration > 0 && width > 0 && height > 0, "无有效视频");
    Ok(Info {
        width,
        height,
        duration,
    })
}
