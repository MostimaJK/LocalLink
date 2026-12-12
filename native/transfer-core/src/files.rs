use crate::{invalid, Stream};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

/// Caller supplies a trusted source and an authenticated, task-bound stream.
pub fn send_file(path: &Path, expected: u64, wire: impl Write) -> io::Result<()> {
    let input = File::open(path)?;
    let metadata = input.metadata()?;
    if !metadata.is_file() || metadata.len() != expected {
        return Err(invalid("source size changed"));
    }
    Stream::new(expected).send(input, wire, 256 * 1024)
}

/// Only for a new transfer. The caller authorizes the destination directory.
/// An interrupted or corrupt stream cannot publish a partial file.
pub fn receive_file(wire: impl Read, expected: u64, dest: &Path) -> io::Result<()> {
    let parent = dest
        .parent()
        .ok_or_else(|| invalid("missing destination directory"))?;
    let mut partial = NamedTempFile::new_in(parent)?;
    Stream::new(expected).receive(wire, partial.as_file_mut())?;
    partial.as_file().sync_all()?;
    partial.persist_noclobber(dest).map_err(|e| e.error)?;
    Ok(())
}

/// A pull-based source. HTTPS flow control decides when the next read runs.
pub struct Upload {
    file: File,
    initial: std::fs::Metadata,
    remaining: u64,
    digest: crate::BodyDigest,
}

impl Upload {
    pub fn open(path: &Path, expected: u64) -> io::Result<Self> {
        let file = File::open(path)?;
        let initial = file.metadata()?;
        if !initial.is_file() || initial.len() != expected {
            return Err(invalid("source size changed"));
        }
        Ok(Self {
            file,
            initial,
            remaining: expected,
            digest: Default::default(),
        })
    }
    pub fn read_chunk(&mut self) -> io::Result<Vec<u8>> {
        let mut bytes = vec![0; self.remaining.min(256 * 1024) as usize];
        self.file.read_exact(&mut bytes)?;
        self.remaining -= bytes.len() as u64;
        self.digest.update(&bytes);
        Ok(bytes)
    }
    pub fn finish(self) -> io::Result<String> {
        let end = self.file.metadata()?;
        if self.remaining != 0
            || end.len() != self.initial.len()
            || end.modified()? != self.initial.modified()?
        {
            return Err(invalid("source changed during upload"));
        }
        Ok(self.digest.finish())
    }
}
