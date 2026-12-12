use super::*;
use std::io::Cursor;

const BODY: &[u8] = b"Windows updater fixture";

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!("locallink-rust-update-test-{}", Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        Self(directory)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path()) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn release(version: &str) -> Release {
    let tag_name = format!("{TAG_PREFIX}{version}");
    let name = format!("LocalLink-{version}-Tauri-Preview-Portable.exe");
    let base = format!("https://github.com/{REPO}/releases/download/{tag_name}");
    Release {
        tag_name,
        draft: false,
        assets: vec![
            Asset { name: name.clone(), browser_download_url: format!("{base}/{name}"), size: BODY.len() as u64 },
            Asset { name: CHECKSUMS.to_owned(), browser_download_url: format!("{base}/{CHECKSUMS}"), size: 123 },
        ],
    }
}

#[test]
fn chooses_the_latest_valid_tauri_asset_above_current() {
    let mut electron = release("9.0.0");
    electron.tag_name = "v9.0.0".to_owned();
    let mut draft = release("8.0.0");
    draft.draft = true;
    let mut old_channel = release("7.0.0");
    old_channel.assets[0].name = "LocalLink-7.0.0-Portable.exe".to_owned();
    let mut foreign = release("6.0.0");
    foreign.assets[0].browser_download_url = "https://example.test/Portable.exe".to_owned();
    let mut oversize = release("5.0.0");
    oversize.assets[0].size = MAX_EXE + 1;
    let releases = vec![electron, draft, old_channel, foreign, oversize, release("1.2.4"), release("1.2.5"), release("1.2.10")];
    assert_eq!(pick(releases, "1.2.4").unwrap().unwrap().version, "1.2.10");
    assert!(pick(vec![release("1.2.4"), release("1.2.3")], "1.2.4").unwrap().is_none());
    assert!(pick(vec![], "1.2.4-preview").is_err());
}

#[test]
fn enforces_the_manifest_size_and_checksum_before_staging() {
    let root = Temp::new();
    let candidate = candidate(release("1.2.5"), [1, 2, 4]).unwrap().1;
    let hash = format!("{:x}", Sha256::digest(BODY));
    let manifest = format!("\u{feff}{} *{}\r\n", hash.to_uppercase(), candidate.name);
    let mut reported = 0;
    let staged = download_from(&candidate, &root.0, |size| reported = size, |url| {
        Ok(Cursor::new(if url == candidate.manifest { manifest.as_bytes() } else { BODY }))
    }).unwrap();
    assert_eq!(staged.sha256, hash);
    assert_eq!(fs::read(&staged.file).unwrap(), BODY);
    assert_eq!(reported, BODY.len() as u64);
    drop(staged);

    for body in [b"short".as_slice(), b"longer than Windows updater fixture", b"Windows updater forged!"] {
        assert!(download_from(&candidate, &root.0, |_| {}, |url| {
            Ok(Cursor::new(if url == candidate.manifest { manifest.as_bytes() } else { body }))
        }).is_err());
    }
    let duplicate = format!("{manifest}{}", manifest.trim_start_matches('\u{feff}'));
    assert!(checksum(duplicate.as_bytes(), &candidate.name).is_err());
    assert_eq!(fs::read_dir(root.0.join("tauri-downloads")).unwrap().count(), 0);
}

#[test]
fn acknowledges_only_the_expected_version_and_executable() {
    let root = Temp::new();
    let id = Uuid::new_v4();
    let target = root.0.join("LocalLink 测试.exe");
    let wrong = root.0.join("Other.exe");
    fs::write(&target, BODY).unwrap();
    fs::write(&wrong, BODY).unwrap();
    let job = root.0.join("locallink-updates").join(id.to_string());
    fs::create_dir_all(&job).unwrap();
    let config = Job {
        id, pid: std::process::id(), portable: true, target: target.clone(),
        source: root.0.join("copy.exe"), sha256: hash_file(&target).unwrap(), old_hash: hash_file(&wrong).unwrap(),
        user_data: root.0.clone(), version: "1.2.5".to_owned(), ready_timeout: 90,
    };
    write_new(&job.join("config.json"), &serde_json::to_vec(&config).unwrap()).unwrap();
    acknowledge(&id.to_string(), "1.2.4", &target, &root.0).unwrap();
    acknowledge(&id.to_string(), "1.2.5", &wrong, &root.0).unwrap();
    assert!(!job.join("app-ready").exists());
    acknowledge(&id.to_string(), "1.2.5", &target, &root.0).unwrap();
    assert!(job.join("app-ready").is_file());
}

#[test]
#[ignore = "reads live GitHub release metadata over WinHTTP"]
fn checks_public_metadata_using_windows_tls() {
    assert!(check("999.0.0").unwrap().is_none());
}
