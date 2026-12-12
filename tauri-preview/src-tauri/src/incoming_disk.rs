use bytes::Bytes;
use http_body::Body;
use http_body_util::BodyExt;
use std::{
    fs::{self, File},
    io,
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    ptr::null_mut,
    time::Duration,
};
use tokio::io::{AsyncWriteExt, BufWriter};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, MoveFileExW, MOVEFILE_WRITE_THROUGH};

const PARTIALS: &str = ".locallink-partials";
const IDLE: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub enum Failure {
    Io(String),
    Integrity,
    Cancelled,
    Timeout,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, output: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => output.write_str(error),
            Self::Integrity => output.write_str("File integrity check failed"),
            Self::Cancelled => output.write_str("Cancelled by sender"),
            Self::Timeout => output.write_str("Transfer timed out"),
        }
    }
}

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        Self::Io(error.to_string())
    }
}

pub enum Progress {
    Bytes(u64),
    Verifying,
}

pub struct Destination {
    pub path: PathBuf,
    pub disk_identity: Option<String>,
}

pub struct Upload<'a> {
    pub name: &'a str,
    pub size: u64,
    pub sha256: Option<&'a str>,
    pub stream_digest: bool,
}

pub fn free_bytes(path: &Path) -> io::Result<u64> {
    let path = wide(path);
    let mut available = 0;
    // SAFETY: the path is NUL-terminated and available is a writable ULARGE_INTEGER.
    if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut available, null_mut(), null_mut()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(available)
}

pub async fn receive<B>(
    root: &Path,
    upload: Upload<'_>,
    mut body: B,
    cancel: &CancellationToken,
    mut progress: impl FnMut(Progress),
) -> Result<Destination, Failure>
where
    B: Body<Data = Bytes> + Unpin,
    B::Error: std::fmt::Display,
{
    use sha2::{Digest, Sha256};

    let (temp, staged_file) = Staged::new(root, upload.name)?;
    if free_bytes(&temp.parent)? < upload.size {
        return Err(Failure::Io("Not enough disk space".to_owned()));
    }
    let mut writer = BufWriter::with_capacity(512 * 1024, tokio::fs::File::from_std(staged_file));
    let mut hash = Sha256::new();
    let mut received = 0_u64;
    let mut trailer = None;
    loop {
        let frame = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(Failure::Cancelled),
            frame = tokio::time::timeout(IDLE, body.frame()) => frame.map_err(|_| Failure::Timeout)?,
        };
        let Some(frame) = frame else { break };
        let frame = frame.map_err(|error| Failure::Io(error.to_string()))?;
        match frame.into_data() {
            Ok(data) => {
                received = received.checked_add(data.len() as u64)
                    .filter(|size| *size <= upload.size).ok_or(Failure::Integrity)?;
                hash.update(&data);
                writer.write_all(&data).await?;
                progress(Progress::Bytes(received));
            }
            Err(frame) if upload.stream_digest => {
                if let Ok(headers) = frame.into_trailers() {
                    let mut values = headers.get_all("x-locallink-sha256").iter();
                    let digest = values.next().and_then(|value| value.to_str().ok());
                    if values.next().is_some() || trailer.is_some() || digest.is_none() {
                        return Err(Failure::Integrity);
                    }
                    trailer = digest.map(str::to_owned);
                }
            }
            Err(_) => {}
        }
    }

    progress(Progress::Verifying);
    let expected = if upload.stream_digest {
        Some(trailer.as_deref().ok_or(Failure::Integrity)?)
    } else {
        upload.sha256
    };
    if received != upload.size
        || expected.is_some_and(|digest| !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(digest))
    {
        return Err(Failure::Integrity);
    }
    writer.flush().await?;
    writer.get_ref().sync_all().await?;
    let disk_identity = crate::file_send::disk_identity(&writer.into_inner().into_std().await, received);
    if cancel.is_cancelled() {
        return Err(Failure::Cancelled);
    }
    let path = temp.publish()?;
    Ok(Destination { path: crate::search::windows_display_path(&path), disk_identity })
}

struct Staged {
    path: PathBuf,
    parent: PathBuf,
    name: String,
}

impl Staged {
    fn new(root: &Path, name: &str) -> io::Result<(Self, File)> {
        if !crate::file_send::valid_relative(name) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "Unsupported file name"));
        }
        let canonical = root.canonicalize()?;
        let mut parts = name.rsplitn(2, '/');
        let name = parts.next().expect("validated filename");
        let mut parent = canonical.clone();
        if let Some(components) = parts.next() {
            for component in components.split('/') {
                parent.push(component);
                directory(&parent)?;
            }
        }
        let parent = parent.canonicalize()?;
        if !parent.starts_with(&canonical) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Receive folder changed"));
        }
        let staging = parent.join(PARTIALS);
        directory(&staging)?;
        let path = staging.join(format!("{}.part", Uuid::new_v4()));
        let file = File::options().create_new(true).write(true).open(&path)?;
        Ok((Self { path, parent, name: name.to_owned() }, file))
    }

    fn publish(&self) -> io::Result<PathBuf> {
        let staging = self.path.parent().expect("staging directory");
        if self.parent.canonicalize()? != self.parent || staging.canonicalize()? != staging {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Receive folder changed"));
        }
        let name = Path::new(&self.name);
        let stem = name.file_stem().and_then(|stem| stem.to_str()).unwrap_or(&self.name);
        let suffix = name.extension().and_then(|extension| extension.to_str())
            .map(|extension| format!(".{extension}")).unwrap_or_default();
        let source = wide(&self.path);
        for index in 0..10_000 {
            let name = if index == 0 { self.name.clone() } else { format!("{stem} ({index}){suffix}") };
            let path = self.parent.join(name);
            let target = wide(&path);
            // SAFETY: both paths are NUL-terminated. Omitting REPLACE_EXISTING makes publication exclusive.
            if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
                return Ok(path);
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(error);
            }
        }
        Err(io::Error::new(io::ErrorKind::AlreadyExists, "Too many files with the same name"))
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if let Some(parent) = self.path.parent() {
            if parent.canonicalize().is_ok_and(|resolved| resolved == parent) {
                let _ = fs::remove_file(&self.path);
                let _ = fs::remove_dir(parent);
            }
        }
    }
}

fn directory(path: &Path) -> io::Result<()> {
    match fs::create_dir(path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() && meta.file_attributes() & 0x400 == 0 {
        return Ok(());
    }
    Err(io::Error::new(io::ErrorKind::PermissionDenied, "Receive directory is linked or unavailable"))
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}
