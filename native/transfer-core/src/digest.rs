use super::{invalid, Digest, Sha256};
use std::io::{self, Read};

/// Pre-hash peers without streaming digest support. Check cancellation between reads.
pub fn file_digest(path: &std::path::Path, cancelled: impl Fn() -> bool) -> io::Result<String> {
    if cancelled() {
        return Err(io::ErrorKind::Interrupted.into());
    }
    let mut file = std::fs::File::open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(invalid("expected a regular file"));
    }
    let mut hash = Sha256::new();
    let mut buf = vec![0; 256 * 1024];
    let mut remaining = meta.len();
    while remaining > 0 {
        if cancelled() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let len = remaining.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..len])?;
        hash.update(&buf[..len]);
        remaining -= len as u64;
    }
    let end = file.metadata()?;
    if end.len() != meta.len() || end.modified()? != meta.modified()? {
        return Err(invalid("source changed during digest"));
    }
    Ok(format!("{:x}", hash.finalize()))
}

/// Incremental digest for the existing HTTPS body and trailer protocol.
#[derive(Default)]
pub struct BodyDigest(Sha256);

impl BodyDigest {
    pub fn update(&mut self, bytes: &[u8]) {
        self.0.update(bytes);
    }

    pub fn finish(self) -> String {
        format!("{:x}", self.0.finalize())
    }
}
