use serde::Serialize;
use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf, Prefix},
    time::{Duration, Instant, UNIX_EPOCH},
};

#[derive(Serialize)]
pub struct Match {
    path: PathBuf,
    name: String,
    kind: &'static str,
    size: Option<u64>,
    modified: u128,
}

#[derive(Serialize)]
pub struct Search {
    pub results: Vec<Match>,
    pub partial: bool,
    pub engine: &'static str,
}

impl Search {
    pub fn retain_in(&mut self, roots: &[PathBuf]) {
        self.results.retain(|item| roots.iter().any(|root| item.path.starts_with(root)));
    }

    pub fn paths(&self) -> impl Iterator<Item = &PathBuf> {
        self.results.iter().map(|item| &item.path)
    }
}

fn checked_path(root: &Path, path: &Path) -> Option<Match> {
    checked_in_roots(std::slice::from_ref(&root), path)
}

fn checked_in_roots(roots: &[impl AsRef<Path>], path: &Path) -> Option<Match> {
    let real = path.canonicalize().ok()?;
    if !roots.iter().any(|root| real.starts_with(root.as_ref())) {
        return None;
    }
    let metadata = fs::symlink_metadata(&real).ok()?;
    let kind = if metadata.is_file() {
        "file"
    } else if metadata.is_dir() {
        "folder"
    } else {
        return None;
    };
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|age| age.as_millis())
        .unwrap_or(0);
    let name = real.file_name()?.to_string_lossy().into_owned();
    Some(Match { path: real, name, kind, size: metadata.is_file().then_some(metadata.len()), modified })
}

pub fn validate(root: &Path, path: &Path) -> Option<PathBuf> {
    let canonical_root = root.canonicalize().ok()?;
    checked_path(&canonical_root, path).map(|item| item.path)
}

pub fn term(query: &str) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() || query.encode_utf16().count() > 180 {
        return Err("Enter a filename (1–180 characters)".to_owned());
    }
    Ok(query.to_lowercase())
}

pub fn windows_display_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return path.to_owned();
    };
    let display_prefix = match prefix.kind() {
        Prefix::VerbatimDisk(drive) => PathBuf::from(format!("{}:", char::from(drive))),
        Prefix::VerbatimUNC(server, share) => {
            let mut unc = std::ffi::OsString::from(r"\\");
            unc.push(server);
            unc.push(r"\");
            unc.push(share);
            PathBuf::from(unc)
        }
        _ => return path.to_owned(),
    };
    display_prefix.join(components.as_path())
}

pub fn from_index<'a>(canonical_roots: &[PathBuf], paths: impl Iterator<Item = &'a str>) -> Search {
    let mut paths = paths.filter(|path| !path.is_empty());
    let results = paths.by_ref().take(50)
        .filter_map(|path| {
            let path = Path::new(path);
            path.is_absolute().then(|| checked_in_roots(canonical_roots, path)).flatten()
        })
        .collect();
    Search { results, partial: paths.next().is_some(), engine: "Everything" }
}

pub fn find(root: &Path, query: &str) -> Result<Search, String> {
    find_roots(&[root.to_owned()], query)
}

pub fn drive_roots() -> Vec<PathBuf> {
    let mask = unsafe { windows_sys::Win32::Storage::FileSystem::GetLogicalDrives() };
    (b'A'..=b'Z').enumerate().filter(|(index, _)| mask & (1 << index) != 0)
        .map(|(_, letter)| PathBuf::from(format!("{}:\\", char::from(letter))))
        .collect()
}

pub fn find_roots(roots: &[PathBuf], query: &str) -> Result<Search, String> {
    let term = term(query)?;
    let canonical_roots: Vec<_> = roots.iter().filter_map(|root| root.canonicalize().ok()).collect();
    if canonical_roots.is_empty() {
        return Err("Choose a search folder first".to_owned());
    }
    let mut response = Search { results: Vec::new(), partial: false, engine: "LocalLink (Rust)" };
    let exact = Path::new(query.trim());
    if exact.is_absolute() {
        response.results.extend(checked_in_roots(&canonical_roots, exact));
        return Ok(response);
    }

    let mut pending: std::collections::VecDeque<_> = canonical_roots.iter().map(|root| (root, root.clone())).collect();
    let deadline = Instant::now() + Duration::from_secs(6);
    let mut visited = 0;
    'scan: while let Some((root, directory)) = pending.pop_front() {
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(_) => {
                response.partial = true;
                continue;
            }
        };
        for entry in entries {
            if visited >= 60_000 || Instant::now() >= deadline {
                response.partial = true;
                break 'scan;
            }
            visited += 1;
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    response.partial = true;
                    continue;
                }
            };
            let path = entry.path();
            let metadata = match fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };
            if metadata.file_attributes() & 0x400 != 0 {
                continue;
            }
            if metadata.is_dir() {
                pending.push_back((root, path.clone()));
            }
            if entry.file_name().to_string_lossy().to_lowercase().contains(&term) {
                response.results.extend(checked_path(root, &path));
                if response.results.len() >= 100 {
                    trim_recent(&mut response);
                }
            }
        }
    }
    trim_recent(&mut response);
    Ok(response)
}

fn trim_recent(search: &mut Search) {
    search.results.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
    search.partial |= search.results.len() > 50;
    search.results.truncate(50);
}

#[cfg(test)]
mod tests {
    use super::{find, validate};
    use std::{fs, time::{SystemTime, UNIX_EPOCH}};

    #[test]
    fn search_only_returns_files_within_the_selected_folder() {
        let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("locallink-search-test-{}-{id}", std::process::id()));
        let folder = root.join("内側");
        fs::create_dir_all(&folder).unwrap();
        let selected = folder.join("Match.txt");
        let outside = root.join("Match.txt");
        fs::write(&selected, b"inside").unwrap();
        fs::write(&outside, b"outside").unwrap();

        let found = find(&folder, "MATCH").unwrap();
        assert_eq!(found.paths().cloned().collect::<Vec<_>>(), vec![selected.canonicalize().unwrap()]);
        assert!(validate(&folder, &outside).is_none());
        assert!(find(&folder, outside.to_str().unwrap()).unwrap().results.is_empty());

        fs::remove_file(selected).unwrap();
        fs::remove_file(outside).unwrap();
        fs::remove_dir(folder).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
