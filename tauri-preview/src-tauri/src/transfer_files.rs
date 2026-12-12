use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io::{self, Read}, os::windows::ffi::OsStrExt, path::Path, ptr::null};
use windows::{
    core::{w, Interface, PCWSTR},
    Win32::{
        Foundation::GENERIC_READ,
        Graphics::Imaging::{
            CLSID_WICImagingFactory, GUID_ContainerFormatGif, GUID_ContainerFormatJpeg,
            GUID_ContainerFormatPng, GUID_ContainerFormatWebp, GUID_WICPixelFormat32bppRGBA,
            IWICBitmapDecoder, IWICBitmapFrameDecode, IWICBitmapSource, IWICImagingFactory, IWICPalette, WICBitmapDitherTypeNone, WICBitmapInterpolationModeFant,
            WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand,
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            StructuredStorage::{PropVariantClear, PropVariantToUInt32WithDefault, PROPVARIANT},
        },
        UI::Shell::{
            FileOperation, IFileOperation, IFileOperationProgressSink, IShellItem,
            SHCreateItemFromParsingName, SHCreateMemStream,
            FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_NOERRORUI,
        },
    },
};

const MAX_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_IMAGE_PIXELS: u64 = 25_000_000;

struct ComApartment;
impl ComApartment {
    fn enter() -> Result<Self, String> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }.map_err(display)?;
        Ok(Self)
    }
}
impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

pub fn preview(path: &Path) -> Result<String, String> {
    let file = crate::file_send::open(path).map_err(display)?;
    if file.metadata().map_err(display)?.len() > MAX_IMAGE_BYTES {
        return Err("Preview unavailable for files over 32 MiB".to_owned());
    }
    let mut image = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut image).map_err(display)?;
    if image.len() as u64 > MAX_IMAGE_BYTES {
        return Err("Preview unavailable for files over 32 MiB".to_owned());
    }
    let _com = ComApartment::enter()?;
    let (width, height, rgba) = decode(&image)?;
    let thumbnail = encode_png(width, height, &rgba)?;
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(thumbnail)))
}

pub fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut thumbnail = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut thumbnail, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(display)?;
        writer.write_image_data(rgba).map_err(display)?;
    }
    Ok(thumbnail)
}

pub fn original_pixels(path: &Path) -> Result<(u32, u32, Vec<u8>), String> {
    let extension = path.extension().and_then(|part| part.to_str()).unwrap_or_default();
    if !["jpg", "jpeg", "png", "webp", "gif"].iter().any(|kind| extension.eq_ignore_ascii_case(kind)) {
        return Err("Could not read the original image".to_owned());
    }
    let _com = ComApartment::enter()?;
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let factory = imaging_factory()?;
    let decoder = unsafe {
        factory.CreateDecoderFromFilename(PCWSTR(path.as_ptr()), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)
    }.map_err(display)?;
    let frame = first_image_frame(&decoder)?;
    image_pixels(&factory, &frame, None, 50_000_000)
}

fn decode(image: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let factory = imaging_factory()?;
    let stream = unsafe { SHCreateMemStream(Some(image)) }.ok_or("Could not load image data")?;
    let decoder = unsafe { factory.CreateDecoderFromStream(&stream, null(), WICDecodeMetadataCacheOnDemand) }
        .map_err(display)?;
    let frame = first_image_frame(&decoder)?;
    image_pixels(&factory, &frame, Some((480.0, 320.0)), MAX_IMAGE_PIXELS)
}

fn imaging_factory() -> Result<IWICImagingFactory, String> {
    unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }.map_err(display)
}

fn first_image_frame(decoder: &IWICBitmapDecoder) -> Result<IWICBitmapFrameDecode, String> {
    let format = unsafe { decoder.GetContainerFormat() }.map_err(display)?;
    if ![GUID_ContainerFormatPng, GUID_ContainerFormatJpeg, GUID_ContainerFormatGif, GUID_ContainerFormatWebp].contains(&format) {
        return Err("Preview unavailable for this image type".to_owned());
    }
    unsafe { decoder.GetFrame(0) }.map_err(display)
}

fn image_pixels(factory: &IWICImagingFactory, frame: &IWICBitmapFrameDecode, limit: Option<(f64, f64)>, max_pixels: u64) -> Result<(u32, u32, Vec<u8>), String> {
    let (mut width, mut height) = (0, 0);
    unsafe { frame.GetSize(&mut width, &mut height) }.map_err(display)?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > max_pixels {
        return Err("Preview unavailable for this image size".to_owned());
    }
    let orientation = orientation(frame);
    let source: IWICBitmapSource = if let Some((max_width, max_height)) = limit {
        let (max_width, max_height) = if (5..=8).contains(&orientation) { (max_height, max_width) } else { (max_width, max_height) };
        let scale = (max_width / f64::from(width)).min(max_height / f64::from(height)).min(1.0);
        width = (f64::from(width) * scale).round().max(1.0) as u32;
        height = (f64::from(height) * scale).round().max(1.0) as u32;
        let scaler = unsafe { factory.CreateBitmapScaler() }.map_err(display)?;
        unsafe { scaler.Initialize(frame, width, height, WICBitmapInterpolationModeFant) }.map_err(display)?;
        scaler.cast()
    } else {
        frame.cast()
    }.map_err(display)?;
    let converter = unsafe { factory.CreateFormatConverter() }.map_err(display)?;
    unsafe {
        converter.Initialize(&source, &GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeNone,
            None::<&IWICPalette>, 0.0, WICBitmapPaletteTypeCustom)
    }.map_err(display)?;
    let mut pixels = vec![0; (width * height * 4) as usize];
    unsafe { converter.CopyPixels(null(), width * 4, &mut pixels) }.map_err(display)?;
    Ok(orient(width, height, pixels, orientation))
}

fn orientation(frame: &IWICBitmapFrameDecode) -> u32 {
    let Ok(reader) = (unsafe { frame.GetMetadataQueryReader() }) else { return 1 };
    for key in [w!("/app1/ifd/{ushort=274}"), w!("/ifd/{ushort=274}")] {
        let mut data = PROPVARIANT::default();
        let read = unsafe { reader.GetMetadataByName(key, &mut data) }.is_ok();
        let value = unsafe { PropVariantToUInt32WithDefault(&data, 1) };
        let _ = unsafe { PropVariantClear(&mut data) };
        if read && (1..=8).contains(&value) {
            return value;
        }
    }
    1
}

fn orient(width: u32, height: u32, pixels: Vec<u8>, orientation: u32) -> (u32, u32, Vec<u8>) {
    if orientation == 1 || orientation > 8 {
        return (width, height, pixels);
    }
    let (out_width, out_height) = if orientation >= 5 { (height, width) } else { (width, height) };
    let mut rotated = vec![0; pixels.len()];
    for y in 0..height {
        for x in 0..width {
            let (dx, dy) = match orientation {
                2 => (width - 1 - x, y),
                3 => (width - 1 - x, height - 1 - y),
                4 => (x, height - 1 - y),
                5 => (y, x),
                6 => (height - 1 - y, x),
                7 => (height - 1 - y, width - 1 - x),
                8 => (y, width - 1 - x),
                _ => (x, y),
            };
            let src = ((y * width + x) * 4) as usize;
            let dst = ((dy * out_width + dx) * 4) as usize;
            rotated[dst..dst + 4].copy_from_slice(&pixels[src..src + 4]);
        }
    }
    (out_width, out_height, rotated)
}

pub fn recycle_received(path: &Path, recorded_identity: Option<&str>) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Invalid received file path".to_owned());
    }
    match path.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        result => { result.map_err(display)?; }
    }
    let file = crate::file_send::open(path).map_err(display)?;
    let current = crate::file_send::disk_identity(&file, file.metadata().map_err(display)?.len());
    if current.is_none() || current.as_deref() != recorded_identity {
        return Err("Cannot verify the original file. You can remove the history entry.".to_owned());
    }
    let stripped = dunce::simplified(path);
    let wide: Vec<_> = stripped.as_os_str().encode_wide().chain(Some(0)).collect();
    let _com = ComApartment::enter()?;
    let operation: IFileOperation = unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER) }.map_err(display)?;
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None) }.map_err(display)?;
    unsafe {
        operation.SetOperationFlags(FOFX_RECYCLEONDELETE | FOF_NOERRORUI | FOFX_EARLYFAILURE)
            .map_err(display)?;
        operation.DeleteItem(&item, None::<&IFileOperationProgressSink>).map_err(display)?;
    }
    drop(file);
    unsafe { operation.PerformOperations() }.map_err(display)?;
    if unsafe { operation.GetAnyOperationsAborted() }.map_err(display)?.as_bool() || path.exists() {
        return Err("Windows could not move the file to the Recycle Bin".to_owned());
    }
    Ok(())
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::Cursor;

    #[test]
    fn previews_image_and_rejects_recycling_a_modified_file() {
        let path = std::env::temp_dir().join(format!("locallink-preview-{}.png", uuid::Uuid::new_v4()));
        let file = File::create_new(&path).unwrap();
        let mut encoder = png::Encoder::new(file, 640, 320);
        encoder.set_color(png::ColorType::Rgba);
        {
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&vec![255; 640 * 320 * 4]).unwrap();
        }
        let url = preview(&path).unwrap();
        let payload = STANDARD.decode(url.strip_prefix("data:image/png;base64,").unwrap()).unwrap();
        let reader = png::Decoder::new(Cursor::new(payload)).read_info().unwrap();
        assert_eq!((reader.info().width, reader.info().height), (480, 240));
        let (width, height, rgba) = original_pixels(&path).unwrap();
        assert_eq!((width, height), (640, 320));
        assert!(rgba.iter().all(|channel| *channel == 255));
        let original = crate::file_send::open(&path).unwrap();
        let identity = crate::file_send::disk_identity(&original, original.metadata().unwrap().len()).unwrap();
        drop(original);
        fs::write(&path, b"replacement bytes").unwrap();
        assert!(recycle_received(&path, Some(&identity)).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"replacement bytes");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn applies_exif_rotation_after_resizing() {
        let pixels = [[10, 0, 0, 255], [20, 0, 0, 255], [30, 0, 0, 255], [40, 0, 0, 255],
            [50, 0, 0, 255], [60, 0, 0, 255]].concat();
        let (width, height, rotated) = orient(3, 2, pixels, 6);
        assert_eq!((width, height), (2, 3));
        assert_eq!(rotated.chunks_exact(4).map(|pixel| pixel[0]).collect::<Vec<_>>(), [40, 10, 50, 20, 60, 30]);
    }
}
