use std::{ffi::c_void, io, ptr::{null, null_mut}, time::{Duration, Instant}};
use url::Url;
use windows_sys::Win32::Networking::WinHttp::*;

const HOSTS: &[&str] = &[
    "api.github.com", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com",
];

struct Handle(*mut c_void);

impl Handle {
    fn new(raw: *mut c_void) -> Result<Self, String> {
        if raw.is_null() {
            return Err(last_error());
        }
        Ok(Self(raw))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: this wrapper owns a valid WinHTTP handle and closes it exactly once.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

pub struct Response {
    request: Handle,
    _connection: Handle,
    _session: Handle,
    deadline: Instant,
}

impl io::Read for Response {
    fn read(&mut self, data: &mut [u8]) -> io::Result<usize> {
        if data.is_empty() {
            return Ok(0);
        }
        if Instant::now() >= self.deadline {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "Update download timed out"));
        }
        let mut count = 0;
        // SAFETY: the live synchronous request writes at most the supplied buffer length.
        let ok = unsafe {
            WinHttpReadData(self.request.0, data.as_mut_ptr().cast(), data.len().min(u32::MAX as usize) as u32, &mut count)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(count as usize)
    }
}

pub fn get(mut url: Url, deadline: Instant) -> Result<Response, String> {
    for _ in 0..5 {
        let response = request(&url, deadline)?;
        let status = status(&response.request)?;
        match status {
            200..=299 => return Ok(response),
            301 | 302 | 303 | 307 | 308 => {
                let location = location(&response.request)?;
                url = url.join(&location).map_err(|_| "Invalid update redirect")?;
            }
            _ => return Err(format!("Update request failed ({status})")),
        }
    }
    Err("Too many update redirects".to_owned())
}

fn host(url: &Url) -> Result<&str, String> {
    url.host_str()
        .filter(|host| HOSTS.contains(host) && url.scheme() == "https" && url.port().is_none()
            && url.username().is_empty() && url.password().is_none())
        .ok_or_else(|| "Invalid update download host".to_owned())
}

fn request(url: &Url, deadline: Instant) -> Result<Response, String> {
    let host = wide(host(url)?);
    let path = wide(&url[url::Position::BeforePath..url::Position::AfterQuery]);
    let millis = deadline.saturating_duration_since(Instant::now()).min(Duration::from_secs(10)).as_millis();
    if millis == 0 {
        return Err("Update request timed out".to_owned());
    }
    let timeout = millis as i32;
    let agent = wide("LocalLink-Tauri");
    let method = wide("GET");
    let features = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
    // SAFETY: strings are NUL-terminated; null arguments request API defaults. Each Windows
    // handle is checked and retained until all dependent handles have been closed.
    unsafe {
        let session = Handle::new(WinHttpOpen(agent.as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0))?;
        check(WinHttpSetTimeouts(session.0, timeout, timeout, timeout, timeout))?;
        let connection = Handle::new(WinHttpConnect(session.0, host.as_ptr(), 443, 0))?;
        let request = Handle::new(WinHttpOpenRequest(connection.0, method.as_ptr(), path.as_ptr(), null(), null(), null(), WINHTTP_FLAG_SECURE))?;
        check(WinHttpSetOption(request.0, WINHTTP_OPTION_DISABLE_FEATURE, (&features as *const u32).cast(), 4))?;
        check(WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0))?;
        check(WinHttpReceiveResponse(request.0, null_mut()))?;
        Ok(Response { request, _connection: connection, _session: session, deadline })
    }
}

fn status(request: &Handle) -> Result<u32, String> {
    let mut code = 0_u32;
    let mut bytes = 4;
    // SAFETY: WinHTTP is supplied a writable DWORD and its size.
    check(unsafe {
        WinHttpQueryHeaders(request.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(), (&mut code as *mut u32).cast(), &mut bytes, null_mut())
    })?;
    Ok(code)
}

fn location(request: &Handle) -> Result<String, String> {
    let mut buffer = [0_u16; 8192];
    let mut bytes = size_of_val(&buffer) as u32;
    // SAFETY: the UTF-16 output buffer is writable for the specified capacity.
    check(unsafe {
        WinHttpQueryHeaders(request.0, WINHTTP_QUERY_LOCATION, null(),
            buffer.as_mut_ptr().cast(), &mut bytes, null_mut())
    }).map_err(|_| "Invalid update redirect location")?;
    let end = buffer.iter().position(|unit| *unit == 0).unwrap_or(buffer.len());
    String::from_utf16(&buffer[..end]).map_err(|_| "Invalid update redirect location".to_owned())
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

fn check(ok: i32) -> Result<(), String> {
    if ok == 0 { Err(last_error()) } else { Ok(()) }
}

fn last_error() -> String {
    format!("Windows update request failed: {}", io::Error::last_os_error())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_contacts_https_release_hosts_without_credentials() {
        for invalid in [
            "https://github.com.example.test/asset",
            "http://github.com/asset",
            "https://github.com:8443/asset",
            "https://username@github.com/asset",
            "https://github.com@example.test/asset",
        ] {
            assert!(host(&Url::parse(invalid).unwrap()).is_err(), "{invalid}");
        }
        assert_eq!(host(&Url::parse("https://release-assets.githubusercontent.com/asset").unwrap()).unwrap(),
            "release-assets.githubusercontent.com");
    }
}
