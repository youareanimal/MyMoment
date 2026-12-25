// Windows decodes a frame from the actual video. Do not use Shell icon/thumbnail providers:
// a generic file icon or embedded album artwork is not a video frame.
use anyhow::{ensure, Result};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use windows::{
    core::HSTRING,
    Foundation::TimeSpan,
    Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode,
        ExifOrientationMode,
    },
    Media::Editing::{MediaClip, MediaComposition, VideoFramePrecision},
    Storage::StorageFile,
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

pub(super) fn frame(path: &Path) -> Result<Vec<u8>> {
    sample_frames(path,false)
}
pub(super) fn verify_frames(path:&Path)->Result<()>{
    sample_frames(path,true).map(|_|())
}
fn sample_frames(path:&Path,verify:bool) -> Result<Vec<u8>> {
    // Runs on a blocking worker, never the WebView thread. Balance even S_FALSE.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    let _apartment = Apartment;
    let deadline = Instant::now() + Duration::from_secs(if verify {30}else{12});
    macro_rules! wait {
        ($start:expr) => {{
            let op = $start?;
            // IAsyncInfo: 0 = Started. Terminal status GetResults returns the original error.
            while op.Status()?.0 == 0 {
                if Instant::now() >= deadline {
                    let _ = op.Cancel();
                    anyhow::bail!("Windows 视频解码超时")
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            op.GetResults()?
        }};
    }
    let name = HSTRING::from(path.as_os_str());
    let file = wait!(StorageFile::GetFileFromPathAsync(&name));
    let clip = wait!(MediaClip::CreateFromFileAsync(&file));
    let encoding = clip.GetVideoEncodingProperties()?;
    let (w, h) = (encoding.Width()?, encoding.Height()?);
    ensure!(w > 0 && h > 0, "无可用视频轨");
    let clip_ticks = clip.OriginalDuration()?.Duration;
    ensure!(clip_ticks > 0, "无有效视频时长");
    let composition = MediaComposition::new()?;
    composition.Clips()?.Append(&clip)?;
    // Request one constrained dimension so Windows preserves the aspect ratio.
    let (width, height) = if w >= h { (480, 0) } else { (0, 480) };
    // Recovery requires decodable frames across the clip, not just a
    // convenient thumbnail near the start. This is still sampling, not a
    // guarantee of complete video/audio integrity.
    let moments=if verify {
        vec![clip_ticks/10,clip_ticks/2,clip_ticks-clip_ticks/10-1]
    }else{vec![(clip_ticks/4).min(10_000_000)]};
    let mut output=Vec::new();
    for moment in moments {
        let time = TimeSpan {
            Duration: moment,
        };
        let frame = wait!(composition.GetThumbnailAsync(
            time,
            width,
            height,
            VideoFramePrecision::NearestFrame
        ));
        ensure!(frame.Size()? <= 4 * 1024 * 1024, "缩略图过大");
        let decoder = wait!(BitmapDecoder::CreateAsync(&frame));
        let (width, height) = (decoder.PixelWidth()?, decoder.PixelHeight()?);
        ensure!(
            (1..=480).contains(&width) && (1..=480).contains(&height),
            "缩略图尺寸无效"
        );
        let transform = BitmapTransform::new()?;
        let pixels = wait!(decoder.GetPixelDataTransformedAsync(
            BitmapPixelFormat::Rgba8,
            BitmapAlphaMode::Ignore,
            &transform,
            ExifOrientationMode::IgnoreExifOrientation,
            ColorManagementMode::DoNotColorManage
        ))
        .DetachPixelData()?;
        ensure!(
            pixels.len() == width as usize * height as usize * 4,
            "缩略图像素数不符"
        );
        if verify {continue;}
        let rgb: Vec<_> = pixels
            .chunks_exact(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output,82).encode(
            &rgb,width,height,image::ExtendedColorType::Rgb8
        )?;
    }
    Ok(output)
}
