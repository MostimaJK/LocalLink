use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
pub struct TransferFile {
    path: PathBuf,
    name: String,
}

pub fn collect(paths: Vec<PathBuf>) -> Result<Vec<TransferFile>, String> {
    let mut files = BTreeMap::<PathBuf, String>::new();
    for selection in paths {
        let root = selection.parent().ok_or("Select a folder or file inside the drive")?;
        visit(root, &selection, &mut files)?;
    }
    if files.is_empty() {
        return Err("Only empty folders selected".to_owned());
    }
    Ok(files
        .into_iter()
        .map(|(path, name)| TransferFile { path, name })
        .collect())
}

fn visit(root: &Path, path: &Path, files: &mut BTreeMap<PathBuf, String>) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if metadata.file_attributes() & 0x400 != 0 {
        return Err("Symbolic links and junctions are not supported".to_owned());
    }
    if metadata.is_dir() {
        for entry in fs::read_dir(path).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            visit(root, &entry.path(), files)?;
        }
    } else if metadata.is_file() {
        let name = path
            .strip_prefix(root)
            .ok()
            .and_then(Path::to_str)
            .ok_or("A file name cannot be sent on this device")?
            .replace('\\', "/");
        let current = files.entry(path.to_owned()).or_default();
        if name.len() > current.len() {
            *current = name;
        }
    }
    Ok(())
}
