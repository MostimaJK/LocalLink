use rustls::{client::verify_server_name, crypto::ring, pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer, ServerName}, server::ParsedCertificate, ServerConfig};
use std::{fs, sync::Arc, time::{Duration, SystemTime, UNIX_EPOCH}};
use tokio_rustls::TlsAcceptor;

const KEYS: [&str; 3] = ["LOCALLINK_SHARE_HOST", "LOCALLINK_SHARE_CERT", "LOCALLINK_SHARE_KEY"];

pub fn configured() -> bool {
    KEYS.iter().any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()))
}

pub fn load(lifetime: Duration) -> Result<Option<(String, TlsAcceptor)>, String> {
    if !configured() { return Ok(None); }
    let host = std::env::var(KEYS[0]).ok().filter(|host| !host.is_empty() && host.bytes().all(|byte| {
        byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-')
    })).ok_or("Invalid sharing hostname")?.to_ascii_lowercase();
    let cert = fs::read(std::env::var_os(KEYS[1]).ok_or("Sharing certificate path missing")?).map_err(display)?;
    let key = fs::read(std::env::var_os(KEYS[2]).ok_or("Sharing private key path missing")?).map_err(display)?;
    Ok(Some((host.clone(), acceptor(&host, &cert, &key, lifetime)?)))
}

pub fn acceptor(host: &str, chain: &[u8], key: &[u8], lifetime: Duration) -> Result<TlsAcceptor, String> {
    let certs = CertificateDer::pem_slice_iter(chain).collect::<Result<Vec<_>, _>>().map_err(display)?;
    let cert = certs.first().ok_or("Sharing certificate missing")?;
    let (_, x509) = x509_parser::parse_x509_certificate(cert.as_ref()).map_err(display)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(display)?.as_secs();
    let until = x509_parser::time::ASN1Time::from_timestamp((now + lifetime.as_secs()) as i64).map_err(display)?;
    if !x509.validity().is_valid() || until >= x509.validity().not_after {
        return Err("Sharing certificate is not valid for the session lifetime".to_owned());
    }
    let name = ServerName::try_from(host).map_err(display)?;
    verify_server_name(&ParsedCertificate::try_from(cert).map_err(display)?, &name).map_err(display)?;

    let key = PrivateKeyDer::from_pem_slice(key).map_err(display)?;
    #[allow(deprecated)]
    let provider = ring::default_provider();
    let config = ServerConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions().map_err(display)?
        .with_no_client_auth().with_single_cert(certs, key).map_err(display)?;
    Ok(TlsAcceptor::from(Arc::new(config)))
}

fn display(error: impl std::fmt::Display) -> String { error.to_string() }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_the_browser_hostname_and_certificate_key() {
        let identity = rcgen::generate_simple_self_signed(vec!["share.example.test".to_owned()]).unwrap();
        let certificate = identity.cert.pem();
        let key = identity.signing_key.serialize_pem();
        assert!(acceptor("share.example.test", certificate.as_bytes(), key.as_bytes(), Duration::from_secs(900)).is_ok());
        assert!(acceptor("other.example.test", certificate.as_bytes(), key.as_bytes(), Duration::from_secs(900)).is_err());

        let wrong_key = rcgen::KeyPair::generate().unwrap().serialize_pem();
        assert!(acceptor("share.example.test", certificate.as_bytes(), wrong_key.as_bytes(), Duration::from_secs(900)).is_err());
    }
}
