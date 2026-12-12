use crate::{assets, search};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PAYLOAD: &[u8] = include_bytes!("../../.build/everything.zip");
const CREATE_NO_WINDOW: u32 = 0x08000000;
const ES_INSTANCE_UNAVAILABLE: i32 = 8;

pub struct Everything {
    cache: PathBuf,
    data: PathBuf,
    instance: String,
    child: Option<Child>,
    engine: Option<PathBuf>,
}

impl Everything {
    pub fn new(cache: PathBuf, data: PathBuf) -> Self {
        let digest = format!("{:x}", Sha256::digest(data.as_os_str().as_encoded_bytes()));
        let instance = format!("LocalLink-{}", &digest[..16]);
        Self { cache, data, instance, child: None, engine: None }
    }

    pub fn find(&mut self, root: &Path, query: &str) -> Result<Option<search::Search>, String> {
        self.find_in_roots(&[root.to_owned()], false, query)
    }

    pub fn find_in_roots(&mut self, roots: &[PathBuf], all: bool, query: &str) -> Result<Option<search::Search>, String> {
        let term = search::term(query)?;
        if Path::new(query.trim()).is_absolute() {
            return Ok(None);
        }
        let canonical_roots: Vec<_> = roots.iter().filter_map(|root| root.canonicalize().ok()).collect();
        let first = canonical_roots.first().ok_or("Choose a search folder first")?;
        let root = (!all).then_some(first.as_path());
        let tools = assets::extract(&self.cache, "everything", PAYLOAD)?;
        let es = tools.join("everything-es/es.exe");
        let query_dir = QueryDirectory::create(&self.cache).map_err(|error| error.to_string())?;
        let export = query_dir.0.join("results.txt");
        let literal = literal_regex(&term);

        let mut external_present = false;
        for instance in [Some("1.5a"), None] {
            let (absent, result) = query_index(&es, instance, root, &canonical_roots, &literal, &export);
            external_present |= !absent;
            if let Some(result) = result {
                self.stop();
                if !result.results.is_empty() {
                    return Ok(Some(result));
                }
            }
        }
        if external_present {
            return Ok(None);
        }

        let drives = (b'A'..=b'Z')
            .map(|letter| format!("{}:\\", char::from(letter)))
            .filter(|drive| Path::new(drive).is_dir())
            .collect::<Vec<_>>()
            .join(";");
        self.start(tools.join("everything-engine/Everything.exe"), &drives)
            .map_err(|error| error.to_string())?;
        let (_, result) = query_index(&es, Some(&self.instance), root, &canonical_roots, &literal, &export);
        Ok(result.filter(|result| !result.results.is_empty()))
    }

    fn start(&mut self, engine: PathBuf, folders: &str) -> std::io::Result<()> {
        if let Some(child) = &mut self.child {
            if child.try_wait()?.is_none() {
                return Ok(());
            }
        }
        fs::create_dir_all(&self.data)?;
        let child = quiet(&engine)
            .args(["-instance", &self.instance, "-startup", "-config"])
            .arg(self.data.join("Everything.ini"))
            .arg("-db")
            .arg(self.data.join("Everything.db"))
            .args(["-folders", folders])
            .current_dir(&self.data)
            .spawn()?;
        self.child = Some(child);
        self.engine = Some(engine);
        Ok(())
    }

    pub fn stop(&mut self) {
        let Some(mut child) = self.child.take() else { return };
        if child.try_wait().is_ok_and(|status| status.is_some()) {
            return;
        }
        if let Some(engine) = self.engine.take() {
            if let Ok(mut quit) = quiet(&engine).args(["-instance", &self.instance, "-quit"]).spawn() {
                let _ = wait(&mut quit, Duration::from_secs(2));
            }
        }
        let _ = wait(&mut child, Duration::from_secs(2));
    }
}

impl Drop for Everything {
    fn drop(&mut self) {
        self.stop();
    }
}

fn literal_regex(term: &str) -> String {
    use std::fmt::Write;
    let mut pattern = String::new();
    for character in term.chars() {
        if character.is_ascii_alphanumeric() {
            pattern.push(character);
        } else {
            write!(pattern, "\\x{{{:x}}}", u32::from(character)).expect("write to String");
        }
    }
    pattern
}

fn query_index(
    es: &Path, instance: Option<&str>, root: Option<&Path>, roots: &[PathBuf], literal: &str, export: &Path,
) -> (bool, Option<search::Search>) {
    match fs::remove_file(export) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return (false, None),
    }
    let mut command = quiet(es);
    if let Some(instance) = instance {
        command.args(["-instance", instance]);
    }
    command.args(["-timeout", "1800"]);
    if let Some(root) = root {
        command.arg("-path").arg(search::windows_display_path(root));
    }
    let result = command
        .args(["-n", "51", "-sort", "date-modified-descending", "-full-path-and-name", "-utf8-bom", "-export-txt"])
        .arg(export)
        .args(["-regex", literal])
        .spawn()
        .and_then(|mut child| wait(&mut child, Duration::from_millis(2500)));
    match result {
        Ok(status) if status.success() => {
            let mut bytes = Vec::new();
            // 51 NT-length paths plus line breaks and the UTF-8 BOM.
            let output = File::open(export)
                .and_then(|file| file.take(7 * 1024 * 1024).read_to_end(&mut bytes))
                .ok()
                .and_then(|_| std::str::from_utf8(&bytes).ok())
                .map(|text| search::from_index(roots, text.trim_start_matches('\u{feff}').lines()));
            (false, output)
        }
        Ok(status) => (status.code() == Some(ES_INSTANCE_UNAVAILABLE), None),
        Err(_) => (false, None),
    }
}

fn quiet(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command
}

fn wait(child: &mut Child, timeout: Duration) -> std::io::Result<ExitStatus> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "Everything did not respond"))
}

struct QueryDirectory(PathBuf);

impl QueryDirectory {
    fn create(cache: &Path) -> std::io::Result<Self> {
        static ID: AtomicU64 = AtomicU64::new(0);
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let id = ID.fetch_add(1, Ordering::Relaxed);
        let dir = cache.join(format!("everything-query-{}-{stamp}-{id}", std::process::id()));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for QueryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join("results.txt"));
        let _ = fs::remove_dir(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "launches the bundled Windows Everything engine"]
    fn bundled_engine_returns_a_literal_unicode_path() {
        let cache = std::env::temp_dir();
        let fixture = QueryDirectory::create(&cache).unwrap();
        let root = fixture.0.join("source");
        fs::create_dir(&root).unwrap();
        let filename = "收到 [LocalLink]+.txt";
        let file = root.join(filename);
        fs::write(&file, b"LocalLink indexed fixture").unwrap();
        let bin = assets::extract(&fixture.0, "everything", PAYLOAD).unwrap();
        let mut index = Everything::new(fixture.0.clone(), fixture.0.join("index"));
        index.start(bin.join("everything-engine/Everything.exe"), root.to_str().unwrap()).unwrap();
        let canonical = root.canonicalize().unwrap();
        let export = fixture.0.join("results.txt");
        let es = bin.join("everything-es/es.exe");
        let pattern = literal_regex(&filename.to_lowercase());
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut found = None;
        while Instant::now() < deadline {
            let (_, result) = query_index(&es, Some(&index.instance), Some(&canonical), std::slice::from_ref(&canonical), &pattern, &export);
            found = result.and_then(|result| result.paths().next().cloned());
            if found.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(200));
        }
        index.stop();
        let expected = file.canonicalize().unwrap();
        // The fixture parent was made uniquely by QueryDirectory::create.
        if fixture.0.parent() == Some(cache.as_path()) {
            fs::remove_dir_all(&fixture.0).unwrap();
        }
        assert_eq!(found, Some(expected));
    }
}
