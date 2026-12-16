use napi::{bindgen_prelude::AsyncTask, Env, Error, Result, Task};
use napi_derive::napi;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

/// Called only when the registered clipboard accelerator fires.
#[cfg(windows)]
#[napi]
pub fn clipboard_ctrl_side() -> u32 {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    // SAFETY: the API reads only the key states of the two Ctrl keys.
    unsafe {
        u32::from(GetAsyncKeyState(0xa2) < 0) | (u32::from(GetAsyncKeyState(0xa3) < 0) << 1)
    }
}

/// Reject Explorer file copies before Electron materializes any alternate formats.
#[cfg(windows)]
#[napi]
pub fn clipboard_has_files() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn IsClipboardFormatAvailable(format: u32) -> i32;
    }
    const CF_HDROP: u32 = 15;
    // SAFETY: this read-only Win32 query takes a numeric format and no pointers.
    unsafe { IsClipboardFormatAvailable(CF_HDROP) != 0 }
}

#[napi]
pub struct BlakeDigest(blake3::Hasher);

#[napi]
impl BlakeDigest {
    #[napi(factory)]
    pub fn create() -> Self {
        Self(blake3::Hasher::new())
    }
    #[napi]
    pub fn update(&mut self, bytes: &[u8]) {
        self.0.update(bytes);
    }
    #[napi]
    pub fn finish(&self) -> String {
        self.0.finalize().to_hex().to_string()
    }
}

#[napi]
pub struct DigestJob(Arc<AtomicBool>);

#[napi]
impl DigestJob {
    #[napi(factory)]
    pub fn create() -> Self {
        Self(Arc::new(AtomicBool::new(false)))
    }
    #[napi]
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    #[napi]
    pub fn run(&self, path: String) -> AsyncTask<DigestTask> {
        AsyncTask::new(DigestTask {
            path,
            stop: self.0.clone(),
        })
    }
}
pub struct DigestTask {
    path: String,
    stop: Arc<AtomicBool>,
}
impl Task for DigestTask {
    type Output = String;
    type JsValue = String;
    fn compute(&mut self) -> Result<String> {
        locallink_transfer_core::file_digest(self.path.as_ref(), || {
            self.stop.load(Ordering::Relaxed)
        })
        .map_err(|e| Error::from_reason(e.to_string()))
    }
    fn resolve(&mut self, _: Env, value: String) -> Result<String> {
        Ok(value)
    }
}

#[napi]
pub struct StreamDigest(Option<locallink_transfer_core::BodyDigest>);

#[napi]
impl StreamDigest {
    #[napi(factory)]
    pub fn create() -> Self {
        Self(Some(Default::default()))
    }

    // Borrow the current Node buffer only for this synchronous call.
    #[napi]
    pub fn update(&mut self, bytes: &[u8]) -> Result<()> {
        self.0
            .as_mut()
            .ok_or_else(|| Error::from_reason("Digest finalized"))?
            .update(bytes);
        Ok(())
    }

    #[napi]
    pub fn finish(&mut self) -> Result<String> {
        Ok(self
            .0
            .take()
            .ok_or_else(|| Error::from_reason("Digest finalized"))?
            .finish())
    }
}

use locallink_transfer_core::Upload;
use napi::bindgen_prelude::Buffer;
use std::sync::Mutex;

enum Source {
    Pending(String, u64),
    Open(Upload),
    Closed,
}
type SharedSource = Arc<Mutex<Source>>;
#[napi]
pub struct UploadReader(SharedSource);
#[napi]
impl UploadReader {
    #[napi(factory)]
    pub fn create(path: String, size: i64) -> Result<Self> {
        let len = u64::try_from(size).map_err(|_| Error::from_reason("invalid upload size"))?;
        Ok(Self(Arc::new(Mutex::new(Source::Pending(path, len)))))
    }
    #[napi]
    pub fn read(&self) -> AsyncTask<ReadChunk> {
        AsyncTask::new(ReadChunk(self.0.clone()))
    }
    #[napi]
    pub fn close(&self) {
        if let Ok(mut source) = self.0.try_lock() {
            *source = Source::Closed;
        }
    }
}
pub struct ReadChunk(SharedSource);
#[napi(object)]
pub struct Chunk {
    pub data: Option<Buffer>,
    pub digest: Option<String>,
}
impl Task for ReadChunk {
    type Output = (Vec<u8>, Option<String>);
    type JsValue = Chunk;
    fn compute(&mut self) -> Result<Self::Output> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| Error::from_reason("upload unavailable"))?;
        let mut file = match std::mem::replace(&mut *state, Source::Closed) {
            Source::Pending(path, size) => Upload::open(path.as_ref(), size)?,
            Source::Open(file) => file,
            Source::Closed => return Err(Error::from_reason("upload closed")),
        };
        let bytes = file.read_chunk()?;
        if bytes.is_empty() {
            return Ok((bytes, Some(file.finish()?)));
        }
        *state = Source::Open(file);
        Ok((bytes, None))
    }
    fn resolve(&mut self, _: Env, (bytes, digest): Self::Output) -> Result<Chunk> {
        Ok(Chunk {
            data: if bytes.is_empty() {
                None
            } else {
                Some(bytes.into())
            },
            digest,
        })
    }
}
