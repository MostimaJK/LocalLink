const fs = require('node:fs');
const crypto = require('node:crypto');

// Set LOCALLINK_NATIVE_TRANSFER=0 to force the portable implementation.
let BlakeDigest, DigestJob, StreamDigest, UploadReader;
if (process.env.LOCALLINK_NATIVE_TRANSFER !== '0' && (process.platform === 'win32' || process.env.LOCALLINK_NATIVE_TRANSFER === '1')) {
  try {
    const binding = require(`./transfer-${process.platform}-${process.arch}.node`);
    if (typeof binding.DigestJob?.create === 'function' &&
        typeof binding.StreamDigest?.create === 'function') {
      ({BlakeDigest, DigestJob, StreamDigest, UploadReader} = binding);
    }
  } catch (error) {
    console.warn('[transfer] Native digest unavailable, using Node:', error.code);
  }
}

async function fileDigest(file, signal) {
  signal?.throwIfAborted();
  if (!DigestJob) {
    const sha = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file, {signal, highWaterMark: 256 * 1024})) sha.update(chunk);
    return sha.digest('hex');
  }
  const job = DigestJob.create();
  const cancel = () => job.cancel();
  signal?.addEventListener('abort', cancel, {once:true});
  try {
    const result = await job.run(file);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

// Per-chunk native calls have not yet shown a consistent throughput gain.
const streamEngine = StreamDigest && process.env.LOCALLINK_NATIVE_STREAM === '1' ? 'rust' : 'node';

function createBodyDigest(blake=false) {
  if(blake) {
    if(!BlakeDigest)throw Error('BLAKE3 unavailable');
    return BlakeDigest.create();
  }
  if (streamEngine === 'rust') return StreamDigest.create();
  const sha = crypto.createHash('sha256');
  return {update: bytes => sha.update(bytes), finish: () => sha.digest('hex')};
}

const nativeUpload = !!UploadReader && process.env.LOCALLINK_NATIVE_UPLOAD !== '0';

async function* uploadChunks(file, request) {
  const reader = UploadReader.create(file.path, file.size);
  try {
    while (!request.destroyed) {
      const {data,digest} = await reader.read();
      if (request.destroyed) return;
      if (digest) {
        request.addTrailers({'X-LocalLink-SHA256':digest});
        return;
      }
      yield data;
    }
  } finally {
    reader.close();
  }
}

module.exports = { hasBlake:!!BlakeDigest, nativeUpload, uploadChunks, streamEngine, createBodyDigest, fileDigest, engine: DigestJob ? 'rust' : 'node' };
