use std::{io, os::windows::ffi::OsStrExt, path::Path, ptr::{null, null_mut}};
use windows_sys::Win32::{
    System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::{Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteW}, WindowsAndMessaging::SW_SHOWNORMAL},
};

pub fn open(path: &Path, reveal: bool) -> Result<(), String> {
    if !path.is_absolute() || !path.is_file() {
        return Err("File is no longer available".to_owned());
    }
    let path: Vec<u16> = dunce::simplified(path).as_os_str().encode_wide().chain(Some(0)).collect();
    if reveal {
        return reveal_file(&path);
    }
    let result = unsafe {
        ShellExecuteW(null_mut(), null(), path.as_ptr(), null(), null(), SW_SHOWNORMAL)
    } as isize;
    if result <= 32 {
        return Err(format!("Windows could not open the file (shell error {result})"));
    }
    Ok(())
}

fn reveal_file(path: &[u16]) -> Result<(), String> {
    let result = unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) };
    if result < 0 {
        return Err(io::Error::from_raw_os_error(result).to_string());
    }
    let mut item = null_mut();
    let parsed = unsafe { SHParseDisplayName(path.as_ptr(), null_mut(), &mut item, 0, null_mut()) };
    let result = if parsed < 0 {
        parsed
    } else {
        unsafe { SHOpenFolderAndSelectItems(item, 0, null(), 0) }
    };
    unsafe {
        if !item.is_null() {
            CoTaskMemFree(item.cast());
        }
        CoUninitialize();
    }
    if result < 0 { Err(io::Error::from_raw_os_error(result).to_string()) } else { Ok(()) }
}
