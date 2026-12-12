mod http;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;

const REPO: &str = "MostimaJK/LocalLink";
const TAG_PREFIX: &str = "tauri-windows-preview-";
const MAX_EXE: u64 = 82_049_836;
const CHECKSUMS: &str = "SHA256SUMS.txt";
const HELPER: &[u8] = include_bytes!("../../../../desktop/lib/update-restart.ps1");

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    version: String,
    name: String,
    size: u64,
    file: String,
    manifest: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

pub struct Staged {
    file: PathBuf,
    sha256: String,
    version: String,
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.file);
    }
}

#[derive(Default)]
pub struct Status {
    pub candidate: Option<Candidate>,
    pub staged: Option<Staged>,
    pub checked: bool,
    pub checking: bool,
    pub downloading: bool,
    pub applying: bool,
    pub downloaded: u64,
    pub error: Option<String>,
}

impl Status {
    pub fn snapshot(&self) -> Value {
        json!({
            "checked": self.checked,
            "version": self.candidate.as_ref().map(|c| &c.version),
            "size": self.candidate.as_ref().map(|c| c.size),
            "downloaded": self.downloaded,
            "downloading": self.downloading,
            "ready": self.staged.is_some(),
            "error": self.error,
        })
    }
}

fn version(text: &str) -> Option<[u64; 3]> {
    let mut parts = text.split('.');
    let mut result = [0; 3];
    for number in &mut result {
        let item = parts.next()?;
        if item.is_empty() || !item.bytes().all(|digit| digit.is_ascii_digit()) {
            return None;
        }
        *number = item.parse().ok()?;
    }
    parts.next().is_none().then_some(result)
}

fn candidate(release: Release, current: [u64; 3]) -> Option<([u64; 3], Candidate)> {
    let tag = release.tag_name.strip_prefix(TAG_PREFIX)?;
    let parsed = version(tag)?;
    if release.draft || parsed <= current {
        return None;
    }
    let name = format!("LocalLink-{tag}-Tauri-Preview-Portable.exe");
    let base = format!("https://github.com/{REPO}/releases/download/{}/", release.tag_name);
    let file = release.assets.iter().find(|asset| {
        asset.name == name && asset.browser_download_url == format!("{base}{name}") && (1..=MAX_EXE).contains(&asset.size)
    })?;
    let manifest = release.assets.iter().find(|asset| {
        asset.name == CHECKSUMS && asset.browser_download_url == format!("{base}{CHECKSUMS}")
    })?;
    Some((parsed, Candidate {
        version: tag.to_owned(), name, size: file.size,
        file: file.browser_download_url.clone(), manifest: manifest.browser_download_url.clone(),
    }))
}

fn pick(releases: Vec<Release>, current: &str) -> Result<Option<Candidate>, String> {
    let current = version(current).ok_or("Invalid update version")?;
    Ok(releases.into_iter().filter_map(|release| candidate(release, current))
        .max_by_key(|(parsed, _)| *parsed).map(|(_, candidate)| candidate))
}

pub fn check(current: &str) -> Result<Option<Candidate>, String> {
    let endpoint = format!("https://api.github.com/repos/{REPO}/releases?per_page=15");
    let response = get(&endpoint, Instant::now() + Duration::from_secs(10))?;
    let metadata = limited(response, 2 * 1024 * 1024)?;
    let releases = serde_json::from_slice(&metadata).map_err(|_| "Invalid update version list")?;
    pick(releases, current)
}

fn get(url: &str, deadline: Instant) -> Result<http::Response, String> {
    http::get(Url::parse(url).map_err(display)?, deadline)
}

fn limited(response: impl Read, max: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    response.take(max + 1).read_to_end(&mut bytes).map_err(display)?;
    if bytes.len() as u64 > max {
        return Err("Update metadata is too large".to_owned());
    }
    Ok(bytes)
}

fn checksum(manifest: &[u8], name: &str) -> Result<String, String> {
    let text = std::str::from_utf8(manifest).map_err(display)?;
    let mut hashes = text.trim_start_matches('\u{feff}').lines().filter_map(|line| {
        let (hash, filename) = line.trim().split_once(char::is_whitespace)?;
        let filename = filename.trim_start();
        let filename = filename.strip_prefix('*').unwrap_or(filename);
        (filename == name && hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .then_some(hash)
    });
    let hash = hashes.next().ok_or("The Tauri release has no unique checksum for this file")?;
    if hashes.next().is_some() {
        return Err("The Tauri release has no unique checksum for this file".to_owned());
    }
    Ok(hash.to_ascii_lowercase())
}

pub fn download(candidate: &Candidate, data: &Path, report: impl FnMut(u64)) -> Result<Staged, String> {
    let deadline = Instant::now() + Duration::from_secs(20 * 60);
    download_from(candidate, data, report, |url| get(url, deadline))
}

fn download_from<R: Read>(
    candidate: &Candidate, data: &Path, mut report: impl FnMut(u64), mut get: impl FnMut(&str) -> Result<R, String>,
) -> Result<Staged, String> {
    let manifest = limited(get(&candidate.manifest)?, 64 * 1024)?;
    let expected = checksum(&manifest, &candidate.name)?;
    let mut response = get(&candidate.file)?;
    let dir = data.join("tauri-downloads");
    fs::create_dir_all(&dir).map_err(display)?;
    let file = dir.join(format!("{}.pending", Uuid::new_v4()));
    let mut output = File::options().write(true).create_new(true).open(&file).map_err(display)?;
    let staged = Staged { file, sha256: expected, version: candidate.version.clone() };
    let mut buffer = vec![0; 64 * 1024];
    let mut hasher = Sha256::new();
    let mut bytes = 0_u64;
    let mut last = Instant::now();
    loop {
        let read = response.read(&mut buffer).map_err(display)?;
        if read == 0 {
            break;
        }
        bytes += read as u64;
        if bytes > candidate.size || bytes > MAX_EXE {
            return Err("Update exceeded its declared size".to_owned());
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(display)?;
        if last.elapsed() >= Duration::from_millis(250) {
            report(bytes);
            last = Instant::now();
        }
    }
    if bytes != candidate.size || format!("{:x}", hasher.finalize()) != staged.sha256 {
        return Err("Update download checksum mismatch".to_owned());
    }
    output.sync_all().map_err(display)?;
    report(bytes);
    Ok(staged)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: Uuid,
    pid: u32,
    portable: bool,
    target: PathBuf,
    source: PathBuf,
    sha256: String,
    old_hash: String,
    user_data: PathBuf,
    version: String,
    ready_timeout: u32,
}

pub fn apply(staged: &Staged, target: &Path, data: &Path) -> Result<Uuid, String> {
    let parent = target.parent().ok_or("Update target not found")?;
    if !target.is_absolute() || !target.is_file() {
        return Err("Update target not found".to_owned());
    }
    let id = Uuid::new_v4();
    let job_dir = data.join("locallink-updates").join(id.to_string());
    fs::create_dir_all(&job_dir).map_err(display)?;
    let source = parent.join(format!(".locallink-update-{id}.exe"));
    let mut copied = File::options().write(true).create_new(true).open(&source).map_err(display)?;
    let result = (|| {
        io::copy(&mut File::open(&staged.file).map_err(display)?.take(MAX_EXE + 1), &mut copied).map_err(display)?;
        copied.sync_all().map_err(display)?;
        drop(copied);
        if hash_file(&source)? != staged.sha256 {
            return Err("Update checksum mismatch".to_owned());
        }
        let config = Job {
            id, pid: std::process::id(), portable: true, target: target.to_path_buf(), source: source.clone(),
            sha256: staged.sha256.clone(), old_hash: hash_file(target)?, user_data: data.to_path_buf(),
            version: staged.version.clone(), ready_timeout: 90,
        };
        start_helper(&job_dir, &config)?;
        Ok(id)
    })();
    if result.is_err() {
        let _ = fs::remove_file(source);
    }
    result
}

fn hash_file(path: &Path) -> Result<String, String> {
    let mut digest = Sha256::new();
    io::copy(&mut File::open(path).map_err(display)?, &mut digest).map_err(display)?;
    Ok(format!("{:x}", digest.finalize()))
}

fn start_helper(job: &Path, config: &Job) -> Result<(), String> {
    let script = job.join("update.ps1");
    let config_file = job.join("config.json");
    write_new(&script, HELPER)?;
    write_new(&config_file, &serde_json::to_vec(config).map_err(display)?)?;
    let log = File::options().create_new(true).write(true).open(job.join("helper.log")).map_err(display)?;
    let system = std::env::var_os("SystemRoot").map(PathBuf::from).ok_or("Windows directory unavailable")?;
    let mut child = Command::new(system.join("System32/WindowsPowerShell/v1.0/powershell.exe"))
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(script).arg("-ConfigPath").arg(config_file)
        .creation_flags(0x08000000)
        .stdin(Stdio::null()).stdout(Stdio::from(log.try_clone().map_err(display)?)).stderr(Stdio::from(log))
        .spawn().map_err(display)?;
    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        if job.join("helper-ready").is_file() {
            return Ok(());
        }
        if let Some(status) = child.try_wait().map_err(display)? {
            return Err(format!("Update helper exited before startup ({status})"));
        }
        thread::sleep(Duration::from_millis(100));
    }
    let _ = fs::write(job.join("cancel"), "1");
    let _ = child.kill();
    let _ = child.wait();
    Err("Update helper could not start".to_owned())
}

pub fn acknowledge(raw_id: &str, current: &str, target: &Path, data: &Path) -> Result<(), String> {
    let id = Uuid::parse_str(raw_id).map_err(|_| "Invalid update identifier")?;
    let job = data.join("locallink-updates").join(id.to_string());
    let bytes = limited(File::open(job.join("config.json")).map_err(display)?, 64 * 1024)?;
    let config: Job = serde_json::from_slice(&bytes).map_err(display)?;
    if config.id == id && config.version == current && config.portable
        && config.target.canonicalize().map_err(display)? == target.canonicalize().map_err(display)?
    {
        fs::write(job.join("app-ready"), "1").map_err(display)?;
    }
    Ok(())
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    File::options().write(true).create_new(true).open(path).and_then(|mut file| file.write_all(bytes)).map_err(display)
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests;
