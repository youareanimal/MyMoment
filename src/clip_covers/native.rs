// Windows decodes a frame from the actual video. Do not use Shell icon/thumbnail providers:
// a generic file icon or embedded album artwork is not a video frame.
use anyhow::{bail, ensure, Context, Result};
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
    Win32::Media::MediaFoundation::{MFOffset, MFVideoArea},
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

pub(super) fn frame(path: &Path) -> Result<Vec<u8>> {
    // Keep the original WinRT path first: it samples at ~25% of the clip
    // (capped at 10 s), so making Media Foundation the default would change
    // the frame choice for every cover WinRT can already produce.
    // WinRT's StorageFile broker rejects paths outside the app's allowed
    // locations, so fall back to Media Foundation (Win32 file access) then.
    match frame_winrt(path) {
        Ok(bytes) => Ok(bytes),
        Err(_) => frame_mf(path),
    }
}

fn frame_winrt(path: &Path) -> Result<Vec<u8>> {
    // Runs on a blocking worker, never the WebView thread. Balance even S_FALSE.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    let _apartment = Apartment;
    let deadline = Instant::now() + Duration::from_secs(12);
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
    let time = TimeSpan {
        Duration: (clip_ticks / 4).min(10_000_000),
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
    let rgb: Vec<_> = pixels
        .chunks_exact(4)
        .flat_map(|p| [p[0], p[1], p[2]])
        .collect();
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 82).encode(
        &rgb,
        width,
        height,
        image::ExtendedColorType::Rgb8,
    )?;
    Ok(bytes)
}

/// Alternative decoder: Media Foundation's Source Reader goes through the normal
/// Win32 file API, not the WinRT StorageFile broker. The latter refuses paths
/// outside the app's allowed locations (e.g. a game folder on another drive),
/// which is where most recordings live.
pub(super) fn frame_mf(path: &Path) -> Result<Vec<u8>> {
    use windows::Win32::Media::MediaFoundation::{
        MFCreateAttributes, MFCreateMediaType, MFCreateSourceReaderFromURL, MFShutdown, MFStartup,
        IMFAttributes, IMFMediaType, IMFSample, MFMediaType_Video, MFVideoArea, MFVideoFormat_RGB32,
        MFSTARTUP_FULL, MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_SIZE, MF_MT_MAJOR_TYPE,
        MF_MT_MINIMUM_DISPLAY_APERTURE, MF_MT_SUBTYPE,
        MF_SOURCE_READERF_ENDOFSTREAM, MF_SOURCE_READERF_ERROR,
        MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, MF_SOURCE_READER_FIRST_VIDEO_STREAM, MF_VERSION,
    };

    unsafe { MFStartup(MF_VERSION, MFSTARTUP_FULL)? };
    struct Mf;
    impl Drop for Mf {
        fn drop(&mut self) {
            unsafe {
                let _ = MFShutdown();
            }
        }
    }
    let _mf = Mf;

    let mut attrs: Option<IMFAttributes> = None;
    unsafe { MFCreateAttributes(&mut attrs, 1)? };
    let attrs = attrs.context("无法创建 Media Foundation 属性")?;
    unsafe { attrs.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1)? };

    let url = HSTRING::from(path.as_os_str());
    let reader = unsafe { MFCreateSourceReaderFromURL(&url, &attrs)? };

    let media_type: IMFMediaType = unsafe { MFCreateMediaType()? };
    unsafe {
        media_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        media_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)?;
        reader.SetCurrentMediaType(
            MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32,
            None,
            &media_type,
        )?;
    }

    let deadline = Instant::now() + Duration::from_secs(12);
    let sample = loop {
        let mut flags = 0u32;
        let mut got: Option<IMFSample> = None;
        unsafe {
            reader.ReadSample(
                MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32,
                0,
                None,
                Some(&mut flags),
                None,
                Some(&mut got),
            )?;
        }
        if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
            bail!("Media Foundation 读取失败");
        }
        if let Some(s) = got {
            break s;
        }
        if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
            bail!("视频中没有可用的帧");
        }
        if Instant::now() >= deadline {
            bail!("Media Foundation 读取超时");
        }
    };

    let cur = unsafe { reader.GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32)? };
    let size = unsafe { cur.GetUINT64(&MF_MT_FRAME_SIZE)? };
    let width = (size >> 32) as usize;
    let height = (size & 0xFFFF_FFFF) as usize;
    ensure!(width > 0 && height > 0, "无可用视频轨");
    let mut disp_w = width;
    let mut disp_h = height;
    let mut disp_x = 0usize;
    let mut disp_y = 0usize;
    let mut area_buf = [0u8; std::mem::size_of::<MFVideoArea>()];
    if unsafe { cur.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, &mut area_buf, None) }.is_ok() {
        let area = unsafe { std::ptr::read_unaligned(area_buf.as_ptr().cast::<MFVideoArea>()) };
        if area.Area.cx > 0 && area.Area.cy > 0 {
            let crop = display_crop(width, height, &area)?;
            disp_x = crop.x;
            disp_y = crop.y;
            disp_w = crop.width;
            disp_h = crop.height;
        }
    }
    let raw_stride = unsafe { cur.GetUINT32(&MF_MT_DEFAULT_STRIDE) }
        .map(|v| v as i32)
        .unwrap_or(width as i32 * 4);
    let stride = raw_stride.unsigned_abs() as usize;
    ensure!(stride >= width * 4, "视频帧步长无效");

    let buffer = unsafe { sample.ConvertToContiguousBuffer()? };
    let mut ptr = std::ptr::null_mut::<u8>();
    let mut len = 0u32;
    unsafe { buffer.Lock(&mut ptr, None, Some(&mut len))? };
    let data = unsafe { std::slice::from_raw_parts(ptr, len as usize) }.to_vec();
    unsafe { buffer.Unlock()? };
    ensure!(data.len() >= stride * height, "视频帧数据不完整");

    let mut rgb = Vec::with_capacity(disp_w * disp_h * 3);
    for y in 0..disp_h {
        let display_y = disp_y + y;
        let src_y = if raw_stride < 0 { height - 1 - display_y } else { display_y };
        let row = src_y * stride;
        for x in 0..disp_w {
            let p = row + (disp_x + x) * 4;
            rgb.extend_from_slice(&[data[p + 2], data[p + 1], data[p]]);
        }
    }
    let img = image::RgbImage::from_raw(disp_w as u32, disp_h as u32, rgb)
        .context("无法创建视频帧图像")?;
    let scale = 480.0 / disp_w.max(disp_h) as f32;
    let out_w = ((disp_w as f32 * scale).round() as u32).max(1);
    let out_h = ((disp_h as f32 * scale).round() as u32).max(1);
    let img = image::imageops::thumbnail(&img, out_w, out_h);
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 82).encode(
        img.as_raw(),
        img.width(),
        img.height(),
        image::ExtendedColorType::Rgb8,
    )?;
    Ok(bytes)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DisplayCrop {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}

/// Validate `MF_MT_MINIMUM_DISPLAY_APERTURE` and turn it into a crop rectangle.
/// Offsets are MFOffset signed fixed-point values (whole part + fract / 65536).
fn display_crop(width: usize, height: usize, area: &MFVideoArea) -> Result<DisplayCrop> {
    let fixed = |offset: MFOffset| -> i64 {
        i64::from(offset.value) * 65536 + i64::from(offset.fract)
    };
    let x_fixed = fixed(area.OffsetX);
    let y_fixed = fixed(area.OffsetY);
    ensure!(x_fixed >= 0 && y_fixed >= 0, "显示区域无效");
    let x = (x_fixed / 65536) as usize;
    let y = (y_fixed / 65536) as usize;
    let crop_width = area.Area.cx as usize;
    let crop_height = area.Area.cy as usize;
    ensure!(
        crop_width > 0
            && crop_height > 0
            && x.saturating_add(crop_width) <= width
            && y.saturating_add(crop_height) <= height,
        "显示区域无效"
    );
    Ok(DisplayCrop {
        x,
        y,
        width: crop_width,
        height: crop_height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::SIZE;

    fn area(x: i16, y: i16, w: i32, h: i32) -> MFVideoArea {
        MFVideoArea {
            OffsetX: MFOffset { fract: 0, value: x },
            OffsetY: MFOffset { fract: 0, value: y },
            Area: SIZE { cx: w, cy: h },
        }
    }

    #[test]
    fn display_crop_uses_the_aperture_offset() {
        assert_eq!(
            display_crop(1920, 1088, &area(0, 8, 1920, 1080)).unwrap(),
            DisplayCrop { x: 0, y: 8, width: 1920, height: 1080 }
        );
        assert_eq!(
            display_crop(200, 100, &area(4, 6, 10, 20)).unwrap(),
            DisplayCrop { x: 4, y: 6, width: 10, height: 20 }
        );
    }

    #[test]
    fn display_crop_rejects_offsets_outside_the_frame() {
        assert!(display_crop(200, 100, &area(190, 0, 20, 100)).is_err());
        assert!(display_crop(200, 100, &area(0, 90, 200, 20)).is_err());
        assert!(display_crop(200, 100, &area(-1, 0, 200, 100)).is_err());
    }
}
