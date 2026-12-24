//! Local clip thumbnails only. Artwork downloads and the game index are independent.
use super::Runtime;
use anyhow::{bail, ensure, Context, Result};
use moment::{regular, safe_directory, stamp, verified};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{
    async_runtime::{spawn_blocking, Mutex as AsyncMutex},
    http::{Request, Response},
};
#[cfg(windows)]
mod native;

#[cfg(windows)]
pub(super) fn verify_recovered_frame(path: &Path) -> Result<()> {
    // The same actual Windows decoder used for local video covers.
    native::frame(path).map(|_| ())
}

const CACHE_LIMIT: u64 = 2_000_000;
const SIDECAR_LIMIT: u64 = 15_000_000;
type Key = (i64, i64);

#[derive(Default)]
pub(super) struct Covers {
    // Queue asynchronously. Scrolling through a long list must not occupy the
    // blocking thread pool while waiting for the single native decoder.
    decode: AsyncMutex<()>,
    reads: [AsyncMutex<()>; 2],
    checked: Mutex<VecDeque<([u8; 32], bool)>>,
    failed: Mutex<VecDeque<(Key, Instant)>>,
}
impl Covers {
    // Store only a digest and a verdict: neither full pictures nor filenames.
    fn valid_pixels(&self, bytes: &[u8]) -> bool {
        let key: [u8; 32] = Sha256::digest(bytes).into();
        {
            let local = self.checked.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((_, ok)) = local.iter().find(|(k, _)| k == &key) {
                return *ok;
            }
        }
        let ok = image::load_from_memory_with_format(bytes, image::ImageFormat::Jpeg).is_ok();
        let mut local = self.checked.lock().unwrap_or_else(|e| e.into_inner());
        if local.len() >= 512 {
            local.pop_front();
        }
        local.push_back((key, ok));
        ok
    }
    fn cooling(&self, key: Key) -> bool {
        let now = Instant::now();
        let mut f = self.failed.lock().unwrap_or_else(|e| e.into_inner());
        f.retain(|(_, t)| now.duration_since(*t) < Duration::from_secs(30));
        f.iter().any(|(k, _)| *k == key)
    }
    fn record_failure(&self, key: Key) {
        let mut f = self.failed.lock().unwrap_or_else(|e| e.into_inner());
        if f.len() >= 128 {
            f.pop_front();
        }
        f.push_back((key, Instant::now()));
    }
}

fn jpeg(covers: &Covers, p: &Path, limit: u64, generated: bool) -> Option<Vec<u8>> {
    if !regular(p) || p.metadata().ok()?.len() > limit {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(p)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > limit
        || !bytes.starts_with(&[0xff, 0xd8])
        || !bytes.ends_with(&[0xff, 0xd9])
    {
        return None;
    }
    let dim = image::ImageReader::with_format(Cursor::new(&bytes), image::ImageFormat::Jpeg)
        .into_dimensions()
        .ok()?;
    let max = if generated { 4_000_000 } else { 32_000_000 };
    if dim.0 == 0 || dim.1 == 0 || dim.0 as u64 * dim.1 as u64 > max {
        return None;
    }
    // Headers alone can succeed even when quantization tables or pixel data are broken.
    if !covers.valid_pixels(&bytes) {
        return None;
    }
    Some(bytes)
}
enum Lookup {
    Ready(Vec<u8>),
    Missing {
        video: PathBuf,
        key: Key,
        dir: PathBuf,
        dest: PathBuf,
    },
}
fn lookup(rt: &Runtime, id: i64) -> Result<Lookup> {
    let db = rt.reader()?;
    let p = verified(&db, id)?;
    let (official,scanned,mt):(Option<String>,Option<String>,i64)=db.query_row(
        "SELECT o.poster,v.cover,v.stamp FROM videos v LEFT JOIN official o ON v.key=o.key AND v.size=o.size WHERE v.id=?1",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    drop(db);
    for img in [official, scanned].into_iter().flatten().map(PathBuf::from) {
        if img.parent() == p.parent()
            && img
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("jpeg") || e.eq_ignore_ascii_case("jpg"))
        {
            if let Some(bytes) = jpeg(&rt.thumbs, &img, SIDECAR_LIMIT, false) {
                return Ok(Lookup::Ready(bytes));
            }
        }
    }
    let dir = rt.home.join("thumbnails");
    ensure!(safe_directory(&rt.home), "缩略图目录不可用");
    if dir.symlink_metadata().is_ok() {
        ensure!(safe_directory(&dir), "缩略图目录不可用");
    }
    let dest = dir.join(format!("{id}-{mt}.jpg"));
    if let Some(bytes) = jpeg(&rt.thumbs, &dest, CACHE_LIMIT, true) {
        return Ok(Lookup::Ready(bytes));
    }
    Ok(Lookup::Missing {
        video: p,
        key: (id, mt),
        dir,
        dest,
    })
}
fn generate(rt: &Runtime, id: i64) -> Result<Vec<u8>> {
    // The file may have changed, a sidecar arrived, or another waiter may have populated the cache.
    let (video, key, dir, dest) = match lookup(rt, id)? {
        Lookup::Ready(b) => return Ok(b),
        Lookup::Missing {
            video,
            key,
            dir,
            dest,
        } => (video, key, dir, dest),
    };
    ensure!(!rt.thumbs.cooling(key), "缩略图暂不可用");
    #[cfg(windows)]
    let result = native::frame(&video);
    #[cfg(not(windows))]
    let result: Result<Vec<u8>> = Err(anyhow::anyhow!("当前平台不支持原生视频取帧"));
    let bytes = match result {
        Ok(b) => b,
        Err(_) => {
            rt.thumbs.record_failure(key);
            bail!("Windows 无法解码此录像；请检查视频编码或媒体功能包")
        }
    };
    // Re-verify identity before publishing a new cache entry.
    ensure!(
        verified(&rt.reader()?, id)? == video && stamp(&video.metadata()?) == key.1,
        "录像已变动"
    );
    ensure!(safe_directory(&rt.home), "缩略图目录不可用");
    match fs::create_dir(&dir) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    ensure!(safe_directory(&dir), "缩略图目录不可用");
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    tmp.write_all(&bytes)?;
    tmp.flush()?;
    tmp.persist(dest)?; // same-directory atomic replacement; never modify the source recording
    Ok(bytes)
}
pub(super) async fn respond(rt: Arc<Runtime>, req: Request<Vec<u8>>) -> Result<Response<Vec<u8>>> {
    ensure!(matches!(req.method().as_str(), "GET" | "HEAD"), "method");
    let head = req.method().as_str() == "HEAD";
    let id = req
        .uri()
        .path()
        .strip_prefix("/cover/")
        .context("route")?
        .parse::<i64>()?;
    let first = rt.clone();
    let initial = {
        let _read = rt.thumbs.reads[id.rem_euclid(2) as usize].lock().await;
        spawn_blocking(move || lookup(&first, id)).await??
    };
    let bytes = match initial {
        Lookup::Ready(b) => b,
        Lookup::Missing { .. } => {
            let _gate = rt.thumbs.decode.lock().await;
            let current = rt.clone();
            spawn_blocking(move || generate(&current, id)).await??
        }
    };
    Ok(Response::builder()
        .header("Content-Type", "image/jpeg")
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "http://tauri.localhost")
        .header("Cache-Control", "private, max-age=3600")
        .header("Content-Length", bytes.len())
        .body(if head { vec![] } else { bytes })?)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::sync::atomic::{AtomicBool, AtomicU8};
    fn app(home: PathBuf) -> Arc<Runtime> {
        Arc::new(Runtime {
            home,
            gate: Mutex::new(()),
            watcher: Mutex::new(None),
            dirty: Arc::new(AtomicBool::new(false)),
            scan_phase: AtomicU8::new(0),
            thumbs: Arc::new(Covers::default()),
            update: Mutex::new(None),
            update_progress: Mutex::new(Default::default()),
            restarting: AtomicBool::new(false),
            duplicate_plan: Mutex::new(None),
            repair_progress: Mutex::new(Default::default()),
            repair_cancel: AtomicBool::new(false),
        })
    }
    fn add(db: &rusqlite::Connection, p: &Path, sidecar: &str) -> i64 {
        let m = p.metadata().unwrap();
        db.execute("INSERT INTO videos(key,path,game,account,size,stamp,identity,cover) VALUES(?1,?1,'lol','fixture',?2,?3,?4,?5)",
         rusqlite::params![p.to_str().unwrap(),m.len() as i64,stamp(&m),moment::identity(p).unwrap(),sidecar]).unwrap();
        db.last_insert_rowid()
    }
    fn get(rt: &Arc<Runtime>, id: i64, head: bool) -> Result<Response<Vec<u8>>> {
        let req = Request::builder()
            .method(if head { "HEAD" } else { "GET" })
            .uri(format!("http://moment.localhost/cover/{id}"))
            .body(vec![])?;
        tauri::async_runtime::block_on(respond(rt.clone(), req))
    }
    // Uses the same desktop /cover request handler as a visible recording card, not a mock decoder.
    // Fixture: 2 seconds of flat green video produced from lavfi color, no player footage or game data.
    #[test]
    fn windows_cover_clean_install_using_system_codec() {
        let t = tempfile::tempdir().unwrap();
        let rt = app(t.path().join("index"));
        let db = moment::open(&rt.home).unwrap();
        let video = t.path().join("sample.mp4");
        let data = include_str!("../tests/fixtures/solid-green-h264.base64")
            .split_whitespace()
            .collect::<String>();
        assert!(
            !std::env::current_exe()
                .unwrap()
                .with_file_name("tools")
                .join("ffmpeg.exe")
                .exists(),
            "native clean-install fixture must not have bundled FFmpeg"
        );
        let source = STANDARD.decode(data).unwrap();
        fs::write(&video, &source).unwrap();
        let id = add(&db, &video, "");
        let mf = super::native::frame_mf(&video)
            .expect("Media Foundation source reader must decode the synthetic H.264 fixture");
        let mf_rgb = image::load_from_memory_with_format(&mf, image::ImageFormat::Jpeg)
            .unwrap()
            .to_rgb8();
        assert_eq!(mf_rgb.dimensions(), (480, 270));
        let [mr, mg, mb] = mf_rgb[(220, 140)].0;
        assert!(mg > mr && mg > mb, "expected a green frame from Media Foundation");
        let jpg = get(&rt, id, false)
            .expect("Windows media components must decode the synthetic H.264 fixture")
            .into_body();
        let rgb = image::load_from_memory_with_format(&jpg, image::ImageFormat::Jpeg)
            .unwrap()
            .to_rgb8();
        assert_eq!(rgb.dimensions(), (480, 270));
        let [r, g, b] = rgb[(220, 140)].0;
        assert!(g > r && g > b, "expected a green frame, not a file icon");
        let dest = rt
            .home
            .join("thumbnails")
            .join(format!("{id}-{}.jpg", stamp(&video.metadata().unwrap())));
        assert_eq!(fs::read(&dest).unwrap(), jpg);
        let mt = dest.metadata().unwrap().modified().unwrap();
        // A retained valid cache hit must work even when a new decode for this key would be suppressed.
        rt.thumbs
            .record_failure((id, stamp(&video.metadata().unwrap())));
        assert_eq!(get(&rt, id, false).unwrap().body(), &jpg);
        assert_eq!(dest.metadata().unwrap().modified().unwrap(), mt);
        assert_eq!(get(&rt, id, true).unwrap().body().len(), 0);
        let orig = t.path().join("sample.jpeg");
        let mut original = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut original)
            .encode(&[10, 20, 30], 1, 1, image::ExtendedColorType::Rgb8)
            .unwrap();
        fs::write(&orig, &original).unwrap();
        db.execute(
            "UPDATE videos SET cover=?1 WHERE id=?2",
            rusqlite::params![orig.to_str().unwrap(), id],
        )
        .unwrap();
        assert_eq!(get(&rt, id, false).unwrap().body(), &original);
        // Strip every DQT segment: dimensions and SOI/EOI still look valid but the pixels are not.
        let mut broken = original.clone();
        while let Some(i) = broken.windows(2).position(|w| w == [0xff, 0xdb]) {
            let size = u16::from_be_bytes([broken[i + 2], broken[i + 3]]) as usize;
            broken.drain(i..i + 2 + size);
        }
        assert_eq!(
            image::ImageReader::with_format(Cursor::new(&broken), image::ImageFormat::Jpeg)
                .into_dimensions()
                .unwrap(),
            (1, 1)
        );
        assert!(image::load_from_memory_with_format(&broken, image::ImageFormat::Jpeg).is_err());
        fs::write(&orig, &broken).unwrap();
        assert_eq!(get(&rt, id, false).unwrap().body(), &jpg); // good cache fallback
        fs::write(&dest, &broken).unwrap(); // now both sidecar and cache are damaged
        rt.thumbs.failed.lock().unwrap().clear(); // allow a new generation attempt
        let restored = get(&rt, id, false).unwrap().into_body();
        assert_eq!(
            image::load_from_memory(&restored)
                .unwrap()
                .to_rgb8()
                .dimensions(),
            (480, 270)
        );
        assert_eq!(fs::read(&dest).unwrap(), restored);
        assert_eq!(fs::read(&orig).unwrap(), broken);
        // Changing the file identity/size invalidates even an already cached frame.
        assert_eq!(fs::read(&video).unwrap(), source);
        fs::write(&video, b"replaced").unwrap();
        assert!(get(&rt, id, false).is_err());
    }
    #[test]
    fn invalid_video_and_paths_fail_closed_without_cache_files() {
        let t = tempfile::tempdir().unwrap();
        let rt = app(t.path().join("index"));
        let db = moment::open(&rt.home).unwrap();
        let video = t.path().join("broken.mp4");
        fs::write(&video, b"not a video").unwrap();
        let id = add(&db, &video, "");
        assert!(get(&rt, id, false).is_err());
        assert!(rt.thumbs.cooling((id, stamp(&video.metadata().unwrap()))));
        assert!(get(&rt, id, false).is_err());
        assert!(!rt.home.join("thumbnails").exists());
        assert!(get(&rt, 0, false).is_err());
        let outside = t.path().join("outside");
        fs::create_dir(&outside).unwrap();
        junction::create(&outside, rt.home.join("thumbnails")).unwrap();
        assert!(lookup(&rt, id).is_err());
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
    }
}
