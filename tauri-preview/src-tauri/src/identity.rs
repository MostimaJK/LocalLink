use localsend::crypto::cert::{fingerprint_from_cert_der, generate_self_signed};
use rustls::{
    crypto::ring::default_provider,
    pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
    sign::CertifiedKey,
};
use serde::{Deserialize, Serialize};
use std::{fs::{self, File}, io::{self, Read, Write}, os::windows::ffi::OsStrExt, path::{Path, PathBuf}};
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

pub const FILE_NAME: &str = "locallink-tls.json";

#[derive(Serialize, Deserialize)]
pub struct Identity {
    pub cert: String,
    pub private: String,
}

impl Identity {
    pub fn open(data_dir: &Path) -> Result<Self, String> {
        if let Some(identity) = saved(data_dir)? {
            return Ok(identity);
        }
        let generated = generate_self_signed().map_err(|error| format!("Could not create LocalLink identity: {error}"))?;
        let identity = Self { cert: generated.certificate_pem, private: generated.private_key_pem };
        identity.fingerprint()?;
        persist(data_dir, &data_dir.join(FILE_NAME), &identity)?;
        // Another start may have written an identity concurrently. Always use the committed file.
        Self::load(data_dir)
    }

    pub fn load(data_dir: &Path) -> Result<Self, String> {
        saved(data_dir)?.ok_or_else(|| "The LocalLink identity is unavailable".to_owned())
    }

    pub fn fingerprint(&self) -> Result<String, String> {
        let invalid = |_| "The LocalLink certificate and private key are invalid or do not match".to_owned();
        let certificate = CertificateDer::from_pem_slice(self.cert.as_bytes()).map_err(display)?;
        let key = PrivateKeyDer::from_pem_slice(self.private.as_bytes()).map_err(display)?;
        let certified = CertifiedKey::from_der(vec![certificate], key, &default_provider()).map_err(invalid)?;
        certified.keys_match().map_err(invalid)?;
        let certificate = certified.end_entity_cert().map_err(invalid)?;
        Ok(fingerprint_from_cert_der(certificate).to_ascii_lowercase())
    }
}

pub fn validate_profile(profile: &Path) -> Result<(), String> {
    read(&profile.join(FILE_NAME)).map(|_| ())
}

fn saved(data_dir: &Path) -> Result<Option<Identity>, String> {
    let imported = data_dir.join(crate::profile::PROFILE).join(FILE_NAME);
    match read(&imported)? {
        Some(identity) => Ok(Some(identity)),
        None => read(&data_dir.join(FILE_NAME)),
    }
}

fn read(file: &Path) -> Result<Option<Identity>, String> {
    let input = match File::open(file) {
        Ok(input) => input,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(display(error)),
    };
    let mut bytes = Vec::new();
    input.take(64 * 1024 + 1).read_to_end(&mut bytes).map_err(display)?;
    if bytes.len() > 64 * 1024 {
        return Err("The LocalLink identity file is too large".to_owned());
    }
    let identity: Identity = serde_json::from_slice(&bytes).map_err(display)?;
    identity.fingerprint()?;
    Ok(Some(identity))
}

fn persist(dir: &Path, target: &Path, identity: &Identity) -> Result<(), String> {
    let path = dir.join(format!(".locallink-identity-{}.pending", Uuid::new_v4()));
    let file = File::options().create_new(true).write(true).open(&path).map_err(display)?;
    let staged = Staged(path);
    let result = (|| {
        let mut file = file;
        let json = serde_json::to_vec(identity).map_err(display)?;
        file.write_all(&json).map_err(display)?;
        file.sync_all().map_err(display)
    })();
    result?;
    let from: Vec<_> = staged.0.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = target.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: both pointers reference valid NUL-terminated paths for the duration of the call.
    // No replacement is requested, so an existing identity survives concurrent startups.
    let moved = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) };
    if moved == 0 {
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(display(error));
        }
    }
    Ok(())
}

struct Staged(PathBuf);

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_existing_and_imported_identities_and_rejects_a_mismatched_key() {
        let temp = std::env::temp_dir();
        let data = temp.join(format!("locallink-identity-test-{}", Uuid::new_v4()));
        fs::create_dir(&data).unwrap();
        let created = Identity::open(&data).unwrap();
        let initial = created.fingerprint().unwrap();
        let file = data.join(FILE_NAME);
        let bytes = fs::read(&file).unwrap();
        assert_eq!(Identity::open(&data).unwrap().fingerprint().unwrap(), initial);
        assert_eq!(fs::read(&file).unwrap(), bytes);

        let profile = data.join(crate::profile::PROFILE);
        fs::create_dir(&profile).unwrap();
        let external = generate_self_signed().unwrap();
        let imported = Identity { cert: external.certificate_pem, private: external.private_key_pem };
        let imported_file = profile.join(FILE_NAME);
        fs::write(&imported_file, serde_json::to_vec(&imported).unwrap()).unwrap();
        assert_eq!(Identity::load(&data).unwrap().fingerprint().unwrap(), external.fingerprint.to_ascii_lowercase());
        assert_eq!(fs::read(&file).unwrap(), bytes);
        assert!(validate_profile(&profile).is_ok());

        let mismatch = Identity { cert: imported.cert, private: created.private };
        let invalid = serde_json::to_vec(&mismatch).unwrap();
        fs::write(&imported_file, &invalid).unwrap();
        assert!(validate_profile(&profile).is_err());
        assert!(Identity::open(&data).is_err());
        assert_eq!(fs::read(&imported_file).unwrap(), invalid);
        assert_eq!(fs::read(&file).unwrap(), bytes);
        if data.parent() == Some(temp.as_path()) {
            fs::remove_dir_all(data).unwrap();
        }
    }
}
