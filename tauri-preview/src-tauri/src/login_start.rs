use std::{
    io,
    os::windows::ffi::OsStrExt,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS, ERROR_UNSUPPORTED_TYPE},
    System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW,
        HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
    },
};

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const MAX_COMMAND: usize = 260;

pub fn configure(identifier: &str, enabled: Option<bool>) -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let command = command_for(dunce::simplified(&exe))?;
    let key = wide(RUN_KEY);
    let name = wide(&format!("LocalLink Tauri ({identifier})"));
    let matches = || contains_command(&key, &name, &command);
    match enabled {
        Some(true) => {
            let target = open_key(&key, true)?;
            check(unsafe {
                RegSetValueExW(
                    target.0,
                    name.as_ptr(),
                    0,
                    REG_SZ,
                    command.as_ptr().cast(),
                    (command.len() * size_of::<u16>()) as u32,
                )
            })?;
        }
        Some(false) if matches()? => {
            let target = open_key(&key, false)?;
            let result = unsafe { RegDeleteValueW(target.0, name.as_ptr()) };
            if result != ERROR_FILE_NOT_FOUND {
                check(result)?;
            }
        }
        _ => {}
    }
    matches()
}

fn command_for(exe: &Path) -> Result<Vec<u16>, String> {
    let quote = u16::from(b'"');
    let path: Vec<_> = exe.as_os_str().encode_wide().collect();
    if !exe.is_absolute()
        || path
            .iter()
            .any(|character| *character == 0 || *character == quote)
    {
        return Err("Invalid LocalLink executable path".to_owned());
    }
    if path.len() + 2 > MAX_COMMAND {
        return Err("The executable path is too long for Windows sign-in startup".to_owned());
    }
    Ok(std::iter::once(quote)
        .chain(path)
        .chain([quote, 0])
        .collect())
}

fn contains_command(key: &[u16], name: &[u16], command: &[u16]) -> Result<bool, String> {
    let mut stored = [0_u16; MAX_COMMAND + 1];
    let mut length = size_of_val(&stored) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            stored.as_mut_ptr().cast(),
            &mut length,
        )
    };
    if matches!(
        result,
        ERROR_FILE_NOT_FOUND | ERROR_MORE_DATA | ERROR_UNSUPPORTED_TYPE
    ) {
        return Ok(false);
    }
    check(result)?;
    let units = length as usize / size_of::<u16>();
    Ok(stored.get(..units) == Some(command))
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

fn open_key(key: &[u16], create: bool) -> Result<Key, String> {
    let mut target = null_mut();
    let result = if create {
        unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                0,
                null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                null(),
                &mut target,
                null_mut(),
            )
        }
    } else {
        unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut target,
            )
        }
    };
    check(result)?;
    Ok(Key(target))
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn check(result: u32) -> Result<(), String> {
    if result == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(result as i32).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_in_with_the_exact_portable_path_as_one_argument() {
        let path = Path::new("C:\\LocalLink folder\\本机.exe");
        assert_eq!(
            command_for(path).unwrap(),
            wide("\"C:\\LocalLink folder\\本机.exe\"")
        );
        assert!(command_for(Path::new("Portable.exe")).is_err());
        let long = format!("C:\\{}\\Portable.exe", "a".repeat(MAX_COMMAND));
        assert!(command_for(Path::new(&long)).is_err());
    }
}
