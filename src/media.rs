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
// A generic isom/mp42 brand cannot prove the damaged file's video codec.
// For automatic recovery, require one explicit, unambiguous video brand.
pub(crate) fn explicit_repair_codec(brand:&[u8])->Option<[u8;4]> {
    if brand.len()<8 || brand.len()%4!=0{return None;}
    let mut found=None;
    for tag in brand[..4].chunks_exact(4).chain(brand[8..].chunks_exact(4)){
        let codec:[u8;4]=match tag {
            b"avc1"|b"avc3"=>*b"avc1",
            b"hvc1"|b"hev1"=>*b"hvc1",
            b"av01"=>*b"av01",
            b"vp09"=>*b"vp09",
            _=>continue,
        };
        if found.is_some_and(|v|v!=codec){return None;}
        found=Some(codec);
    }
    found
}
// Compare cadence, not the total number of frames (each clip has a different
// duration). Conservative auto matching requires a complete, constant video
// sample clock; audio may have one shorter final packet. Reject variable-rate,
// missing, fragmented or inconsistent timing tables rather than guessing FPS.
fn repair_sample_clock(f:&mut File,mdia:&[Atom],stbl:&[Atom],is_audio:bool)->Result<(u32,u32)> {
    let mdhd=find(mdia,b"mdhd")?;
    ensure!(mdhd.2-mdhd.1>=24,"媒体轨时基不完整");
    let version=bytes::<1>(f,mdhd.1)?[0];
    ensure!(version<=1&&mdhd.2-mdhd.1>=24+12*version as u64,"未知或不完整的媒体轨时基");
    let offset=mdhd.1+12+8*version as u64;
    let scale=u32::from_be_bytes(bytes(f,offset)?);
    let duration=if version==1 {u64::from_be_bytes(bytes(f,offset+4)?)}else{u32::from_be_bytes(bytes(f,offset+4)?) as u64};
    ensure!(scale>0&&duration>0,"媒体轨时基或时长无效");
    let stts=find(stbl,b"stts")?;
    ensure!(stts.2-stts.1>=16&&bytes::<4>(f,stts.1)?==[0;4],"无效的采样时序表");
    let entries=u32::from_be_bytes(bytes(f,stts.1+4)?) as u64;
    ensure!((1..=4096).contains(&entries)&&stts.2-stts.1==8+8*entries,"采样时序表不完整或过多");
    let mut count=0u64;
    let mut ticks=0u64;
    let mut cadence=0u32;
    for i in 0..entries {
        let at=stts.1+8+8*i;
        let samples=u32::from_be_bytes(bytes(f,at)?);
        let delta=u32::from_be_bytes(bytes(f,at+4)?);
        ensure!(samples>0&&delta>0,"无效的媒体采样时序");
        if i==0 {cadence=delta;}
        ensure!(delta==cadence||(is_audio&&i+1==entries&&samples==1&&delta<cadence),
            "媒体轨存在不一致的采样周期，需手动选择参考");
        count=count.checked_add(samples as u64).context("采样计数过大")?;
        ticks=ticks.checked_add(samples as u64*delta as u64).context("采样时序溢出")?;
    }
    let stsz=find(stbl,b"stsz")?;
    ensure!(stsz.2-stsz.1>=12&&bytes::<4>(f,stsz.1)?==[0;4],"无效的样本大小表");
    let fixed=u32::from_be_bytes(bytes(f,stsz.1+4)?);
    let total=u32::from_be_bytes(bytes(f,stsz.1+8)?) as u64;
    ensure!(total==count&&ticks==duration
        &&stsz.2-stsz.1==12+if fixed==0 {4*total}else{0},
        "媒体采样时序、样本计数或时长不一致");
    // Keep the exact clock and cadence instead of rounding to an integer FPS.
    Ok((scale,cadence))
}

// Compare actual video sample-entry encoding configuration and frame size,
// plus audio sample descriptions. Read only bounded metadata, never mdat.
pub(crate) fn repair_track_profile(path:&Path)->Result<Vec<u8>> {
    let expected=explicit_repair_codec(&healthy_mp4_brand(path)?).context("容器没有唯一明确的视频编码标识")?;
    let mut f=File::open(path)?;
    let size=f.metadata()?.len();
    let top=children(&mut f,Atom([0;4],0,size))?;
    let moov=children(&mut f,find(&top,b"moov")?)?;
    ensure!(!top.iter().any(|a|a.0==*b"moof")&&!moov.iter().any(|a|a.0==*b"mvex"),
        "分片录像的完整采样时序需要手动核对");
    let mut profile=Vec::new();
    let mut video_count=0;
    for tr in moov.iter().filter(|a|a.0==*b"trak"){
        let track=children(&mut f,*tr)?;
        let mdia=children(&mut f,find(&track,b"mdia")?)?;
        let h= find(&mdia,b"hdlr")?;
        ensure!(h.2-h.1>=12,"媒体轨道标识不完整");
        let handler=bytes::<4>(&mut f,h.1+8)?;
        if handler!=*b"vide"&&handler!=*b"soun"{continue;}
        let minf=children(&mut f,find(&mdia,b"minf")?)?;
        let stbl=children(&mut f,find(&minf,b"stbl")?)?;
        let stsd=find(&stbl,b"stsd")?;
        ensure!((8..=65536).contains(&(stsd.2-stsd.1)),"媒体轨道描述不完整或过大");
        ensure!(u32::from_be_bytes(bytes(&mut f,stsd.1+4)?)==1,"存在多个轨道编码配置");
        let entries=children(&mut f,Atom(stsd.0,stsd.1+8,stsd.2))?;
        ensure!(entries.len()==1,"无法确定唯一轨道编码配置");
        let entry=entries[0];
        profile.extend_from_slice(&handler);
        profile.extend_from_slice(&entry.0);
        let mut description=Vec::new();
        if handler==*b"vide" {
            video_count+=1;
            let (codec,config)=match &entry.0 {
                b"avc1"|b"avc3"=>(*b"avc1",*b"avcC"),
                b"hvc1"|b"hev1"=>(*b"hvc1",*b"hvcC"),
                b"av01"=>(*b"av01",*b"av1C"),
                b"vp09"=>(*b"vp09",*b"vpcC"),
                _=>bail!("参考录像使用未知视频编码"),
            };
            ensure!(codec==expected,"参考录像轨道编码与容器标识不一致");
            ensure!(entry.2-entry.1>=78,"参考录像的视频样本描述不完整");
            description.extend_from_slice(&bytes::<4>(&mut f,entry.1+24)?); // width/height
            let boxes=children(&mut f,Atom(entry.0,entry.1+78,entry.2))?;
            let config=find(&boxes,&config)?;
            ensure!((1..=32768).contains(&(config.2-config.1)),"视频编码配置不完整");
            let mut data=vec![0;(config.2-config.1) as usize];
            f.seek(SeekFrom::Start(config.1))?;
            f.read_exact(&mut data)?;
            description.extend_from_slice(&data);
        }else{
            ensure!((1..=65536).contains(&(entry.2-entry.1)),"音频编码配置不完整");
            description.resize((entry.2-entry.1) as usize,0);
            f.seek(SeekFrom::Start(entry.1))?;
            f.read_exact(&mut description)?;
        }
        let (scale,cadence)=repair_sample_clock(&mut f,&mdia,&stbl,handler==*b"soun")?;
        profile.extend_from_slice(&scale.to_le_bytes());
        profile.extend_from_slice(&cadence.to_le_bytes());
        profile.extend_from_slice(&(description.len() as u32).to_le_bytes());
        profile.extend_from_slice(&description);
        ensure!(profile.len()<=256*1024,"参考录像轨道配置过多");
    }
    ensure!(video_count==1,"参考录像没有唯一视频轨道");
    Ok(profile)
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
