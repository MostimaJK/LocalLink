//! Experimental framing for one already authenticated, task-bound stream.
//! The caller owns the temporary destination and commits only after success.
//! Length and offset are big endian. A zero-length frame carries the digest.
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};

mod digest;
mod files;
pub use digest::{file_digest, BodyDigest};
pub use files::{receive_file, send_file, Upload};

pub const MAX_FRAME: usize = 1024 * 1024;
fn invalid(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

fn header(out: &mut impl Write, offset: u64, len: usize) -> io::Result<()> {
    out.write_all(&offset.to_be_bytes())?;
    out.write_all(&(len as u32).to_be_bytes())
}

/// Both endpoints must independently validate any resumed prefix.
pub struct Stream {
    size: u64,
    offset: u64,
    hash: Sha256,
}

impl Stream {
    pub fn new(size: u64) -> Self {
        Self {
            size,
            offset: 0,
            hash: Sha256::new(),
        }
    }

    pub fn resume(mut self, prefix: impl Read, offset: u64, digest: [u8; 32]) -> io::Result<Self> {
        if offset > self.size {
            return Err(invalid("invalid resume offset"));
        }
        if io::copy(&mut prefix.take(offset), &mut self.hash)? != offset
            || self.hash.clone().finalize()[..] != digest
        {
            return Err(invalid("prefix mismatch"));
        }
        self.offset = offset;
        Ok(self)
    }

    /// Input is positioned at the agreed offset and ends at file EOF.
    pub fn send(
        mut self,
        mut src: impl Read,
        mut wire: impl Write,
        frame: usize,
    ) -> io::Result<()> {
        if !(1..=MAX_FRAME).contains(&frame) {
            return Err(invalid("invalid frame size"));
        }
        let mut buf = vec![0; frame];
        while self.offset < self.size {
            let len = (self.size - self.offset).min(frame as u64) as usize;
            src.read_exact(&mut buf[..len])?;
            self.hash.update(&buf[..len]);
            header(&mut wire, self.offset, len)?;
            wire.write_all(&buf[..len])?;
            self.offset += len as u64;
        }
        if src.read(&mut buf[..1])? != 0 {
            return Err(invalid("source grew"));
        }
        header(&mut wire, self.offset, 0)?;
        wire.write_all(&self.hash.finalize())?;
        wire.flush()
    }

    /// Output must be truncated and positioned at the agreed offset.
    pub fn receive(mut self, mut wire: impl Read, mut dst: impl Write) -> io::Result<()> {
        let mut buf = Vec::new();
        loop {
            let mut pos = [0; 8];
            let mut count = [0; 4];
            wire.read_exact(&mut pos)?;
            wire.read_exact(&mut count)?;
            let len = u32::from_be_bytes(count) as usize;
            if u64::from_be_bytes(pos) != self.offset
                || len > MAX_FRAME
                || len as u64 > self.size - self.offset
            {
                return Err(invalid("invalid frame"));
            }
            if len == 0 {
                if self.offset != self.size {
                    return Err(invalid("early end"));
                }
                let mut expected = [0; 32];
                wire.read_exact(&mut expected)?;
                if self.hash.finalize()[..] != expected {
                    return Err(invalid("digest mismatch"));
                }
                return dst.flush();
            }
            buf.resize(len, 0);
            wire.read_exact(&mut buf)?;
            self.hash.update(&buf);
            dst.write_all(&buf)?;
            self.offset += len as u64;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip() {
        for len in [0, 1, 65536, 65537, MAX_FRAME + 1] {
            let data = vec![123; len];
            let mut wire = vec![];
            Stream::new(len as u64)
                .send(&data[..], &mut wire, 65536)
                .unwrap();
            let mut out = vec![];
            Stream::new(len as u64)
                .receive(&wire[..], &mut out)
                .unwrap();
            assert_eq!(out, data);
        }
    }
    #[test]
    fn resumed() {
        let start = || {
            Stream::new(6)
                .resume(&b"abc"[..], 3, Sha256::digest(b"abc").into())
                .unwrap()
        };
        let mut wire = vec![];
        start().send(&b"def"[..], &mut wire, 2).unwrap();
        Stream::new(6).send(&b"abcdef"[..], io::sink(), 2).unwrap();
        let mut out = b"abc".to_vec();
        start().receive(&wire[..], &mut out).unwrap();
        assert_eq!(out, b"abcdef");
        assert_eq!(&wire[wire.len() - 32..], &Sha256::digest(b"abcdef")[..]);
        assert!(Stream::new(6).resume(&b"bad"[..], 3, [0; 32]).is_err());
    }
    #[test]
    fn malformed() {
        let mut wire = vec![];
        Stream::new(3).send(&b"abc"[..], &mut wire, 2).unwrap();
        for i in 0..wire.len() {
            assert!(Stream::new(3).receive(&wire[..i], io::sink()).is_err());
            let mut bad = wire.clone();
            bad[i] ^= 128;
            assert!(Stream::new(3).receive(&bad[..], io::sink()).is_err());
        }
    }
    #[test]
    fn source_changed() {
        for size in [2, 4] {
            assert!(Stream::new(size).send(&b"abc"[..], io::sink(), 2).is_err());
        }
    }
}
