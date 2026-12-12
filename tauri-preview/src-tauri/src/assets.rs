use sha2::{Digest, Sha256};
use std::{fs, io::Cursor, path::{Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}};

pub fn extract(cache: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    fs::create_dir_all(cache).map_err(|error| error.to_string())?;
    let key = format!("{:x}", Sha256::digest(bytes));
    let target = cache.join(format!("{name}-{key}"));
    if target.is_dir() {
        return Ok(target);
    }
    let stage = cache.join(format!("{name}-{key}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    fs::create_dir(&stage).map_err(|error| error.to_string())?;
    let result = (|| {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| error.to_string())?;
        archive.extract(&stage).map_err(|error| error.to_string())?;
        match fs::rename(&stage, &target) {
            Ok(()) => Ok(()),
            Err(_) if target.is_dir() => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    })();
    if stage.is_dir() {
        let _ = fs::remove_dir_all(&stage);
    }
    result.map(|_| target)
}
