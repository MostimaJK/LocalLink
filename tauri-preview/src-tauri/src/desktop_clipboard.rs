use crate::transfer_files;
use std::{
    ffi::OsString,
    fs::{self, OpenOptions},
    io::{self, Write},
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    ptr::{self, null_mut},
    thread,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL, HWND},
    System::{
        DataExchange::{
            CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
            OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
        },
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        Ole::{CF_DIBV5, CF_HDROP, CF_UNICODETEXT},
    },
    UI::Shell::DragQueryFileW,
};

const MAX_PASTE_BYTES: usize = 32 * 1024 * 1024;

pub fn copy_text(owner: isize, text: &str) -> Result<(), String> {
    if text.contains('\0') {
        return Err("Clipboard text contains a null character".to_owned());
    }
    let bytes: Vec<_> = text
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect();
    replace(
        owner,
        [(u32::from(CF_UNICODETEXT), ClipboardBlock::new(&bytes)?)],
    )
}

pub struct ClipboardImage {
    png: Vec<u8>,
    bitmap: Vec<u8>,
}

impl ClipboardImage {
    pub fn read(path: &Path) -> Result<Self, String> {
        let (width, height, rgba) = transfer_files::original_pixels(path)?;
        Ok(Self {
            png: transfer_files::encode_png(width, height, &rgba)?,
            bitmap: bitmap_v5(width, height, &rgba),
        })
    }

    pub fn copy(&self, owner: isize) -> Result<(), String> {
        let format: Vec<u16> = "PNG".encode_utf16().chain([0]).collect();
        let png_format = unsafe { RegisterClipboardFormatW(format.as_ptr()) };
        if png_format == 0 {
            return Err(last_error());
        }
        replace(
            owner,
            [
                (png_format, ClipboardBlock::new(&self.png)?),
                (u32::from(CF_DIBV5), ClipboardBlock::new(&self.bitmap)?),
            ],
        )
    }
}

fn bitmap_v5(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    const HEADER: usize = 124;
    let mut data = vec![0; HEADER];
    data[0..4].copy_from_slice(&(HEADER as u32).to_le_bytes());
    data[4..8].copy_from_slice(&width.to_le_bytes());
    // A negative height stores the top row first, matching the decoded PNG.
    data[8..12].copy_from_slice(&(-(height as i32)).to_le_bytes());
    data[12..14].copy_from_slice(&1_u16.to_le_bytes());
    data[14..16].copy_from_slice(&32_u16.to_le_bytes());
    data[16..20].copy_from_slice(&3_u32.to_le_bytes()); // BI_BITFIELDS
    data[20..24].copy_from_slice(&(rgba.len() as u32).to_le_bytes());
    for (slot, mask) in data[40..56].chunks_exact_mut(4).zip([
        0x00ff_0000_u32,
        0x0000_ff00,
        0x0000_00ff,
        0xff00_0000,
    ]) {
        slot.copy_from_slice(&mask.to_le_bytes());
    }
    data[56..60].copy_from_slice(&0x7352_4742_u32.to_le_bytes()); // LCS_sRGB
    data[108..112].copy_from_slice(&4_u32.to_le_bytes()); // LCS_GM_IMAGES
    data.reserve(rgba.len());
    for pixel in rgba.chunks_exact(4) {
        data.extend([pixel[2], pixel[1], pixel[0], pixel[3]]);
    }
    data
}

pub fn selected_paths(owner: isize) -> Result<Vec<PathBuf>, String> {
    let _clipboard = Clipboard::open(owner)?;
    let format = u32::from(CF_HDROP);
    if unsafe { IsClipboardFormatAvailable(format) } == 0 {
        return Ok(Vec::new());
    }
    let files = unsafe { GetClipboardData(format) };
    if files.is_null() {
        return Err(last_error());
    }
    let count = unsafe { DragQueryFileW(files, u32::MAX, null_mut(), 0) };
    let mut result = Vec::new();
    for index in 0..count {
        let len = unsafe { DragQueryFileW(files, index, null_mut(), 0) };
        if len == 0 || len >= 32_768 {
            return Err("Invalid file path from the clipboard".to_owned());
        }
        let mut wide = vec![0; (len + 1) as usize];
        let read = unsafe { DragQueryFileW(files, index, wide.as_mut_ptr(), len + 1) };
        let path = PathBuf::from(OsString::from_wide(&wide[..len as usize]));
        if read != len || !path.is_absolute() {
            return Err("Invalid file path from the clipboard".to_owned());
        }
        result.push(path);
    }
    Ok(result)
}

pub struct PastedImage {
    pub path: PathBuf,
    keep: bool,
}

impl PastedImage {
    pub fn stage(root: &Path, mime: &str, bytes: &[u8]) -> Result<Self, String> {
        if bytes.is_empty() || bytes.len() > MAX_PASTE_BYTES {
            return Err("Paste a PNG, JPEG, GIF or WebP image up to 32 MiB".to_owned());
        }
        let ext = match mime {
            "image/png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
            "image/jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => "jpg",
            "image/webp" if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => {
                "webp"
            }
            "image/gif" if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => "gif",
            _ => return Err("Paste a PNG, JPEG, GIF or WebP image up to 32 MiB".to_owned()),
        };
        let outbox = root.join("locallink-outbox");
        fs::create_dir_all(&outbox).map_err(error)?;
        let path = outbox.join(format!("Image-{}.{ext}", uuid::Uuid::new_v4()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(error)?;
        let entry = Self { path, keep: false };
        let written = file.write_all(bytes);
        drop(file);
        written.map_err(error)?;
        Ok(entry)
    }

    pub fn retain(mut self) {
        self.keep = true;
    }
}

impl Drop for PastedImage {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_file(&self.path);
        }
    }
}

struct Clipboard;

impl Clipboard {
    fn open(owner: isize) -> Result<Self, String> {
        for _ in 0..6 {
            if unsafe { OpenClipboard(owner as HWND) } != 0 {
                return Ok(Self);
            }
            thread::sleep(Duration::from_millis(20));
        }
        Err(last_error())
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}

struct ClipboardBlock(HGLOBAL);

impl ClipboardBlock {
    fn new(bytes: &[u8]) -> Result<Self, String> {
        let block = Self(unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) });
        if block.0.is_null() {
            return Err(last_error());
        }
        let target = unsafe { GlobalLock(block.0) };
        if target.is_null() {
            return Err(last_error());
        }
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), target.cast(), bytes.len());
            GlobalUnlock(block.0);
        }
        Ok(block)
    }

    fn publish(mut self, format: u32) -> Result<(), String> {
        if unsafe { SetClipboardData(format, self.0) }.is_null() {
            return Err(last_error());
        }
        self.0 = null_mut(); // Windows owns the published block.
        Ok(())
    }
}

impl Drop for ClipboardBlock {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                GlobalFree(self.0);
            }
        }
    }
}

fn replace(
    owner: isize,
    formats: impl IntoIterator<Item = (u32, ClipboardBlock)>,
) -> Result<(), String> {
    let _clipboard = Clipboard::open(owner)?;
    if unsafe { EmptyClipboard() } == 0 {
        return Err(last_error());
    }
    for (format, data) in formats {
        data.publish(format)?;
    }
    Ok(())
}

fn last_error() -> String {
    error(io::Error::last_os_error())
}

fn error(error: io::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn represents_top_down_bgra_without_losing_transparency() {
        let dib = bitmap_v5(1, 2, &[10, 20, 30, 40, 50, 60, 70, 80]);
        assert_eq!(&dib[..4], &124_u32.to_le_bytes());
        assert_eq!(&dib[8..12], &(-2_i32).to_le_bytes());
        assert_eq!(&dib[52..56], &0xff00_0000_u32.to_le_bytes());
        assert_eq!(&dib[124..], &[30, 20, 10, 40, 70, 60, 50, 80]);
    }

    #[test]
    fn retains_only_queued_images_and_rejects_mismatched_formats() {
        let root = std::env::temp_dir().join(format!("locallink-paste-{}", uuid::Uuid::new_v4()));
        assert!(PastedImage::stage(&root, "image/jpeg", b"GIF89a").is_err());
        let image = PastedImage::stage(&root, "image/gif", b"GIF89a").unwrap();
        let discarded = image.path.clone();
        drop(image);
        assert!(!discarded.exists());
        let image = PastedImage::stage(&root, "image/gif", b"GIF89a").unwrap();
        let queued = image.path.clone();
        image.retain();
        assert_eq!(fs::read(&queued).unwrap(), b"GIF89a");
        fs::remove_file(queued).unwrap();
        fs::remove_dir(root.join("locallink-outbox")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
