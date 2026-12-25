//! Read the current Windows user's manual system proxy, without changing it.
//! A configured bypass is authoritative; environment discovery remains the
//! fallback when the Windows manual proxy is not enabled.
use anyhow::{bail, Context, Result};
use url::Url;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Route {
    Environment,
    Direct,
    Proxy(String),
}

// Match WinINet-style '*' host wildcards, case-insensitively. No regex or
// interpretation of user-entered rules as executable code.
fn wildcard(pattern: &str, host: &str) -> bool {
    let pattern = pattern.to_ascii_lowercase();
    let host = host.to_ascii_lowercase();
    let (p, h) = (pattern.as_bytes(), host.as_bytes());
    let (mut pi, mut hi, mut retry) = (0, 0, None);
    while hi < h.len() {
        if pi < p.len() && p[pi] == b'*' {
            pi += 1;
            retry = Some((pi, hi));
        } else if pi < p.len() && p[pi] == h[hi] {
            pi += 1;
            hi += 1;
        } else if let Some((after_star, matched)) = retry {
            hi = matched + 1;
            pi = after_star;
            retry = Some((after_star, hi));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&b| b == b'*')
}

fn bypasses(rules: &str, url: &Url) -> bool {
    let Some(host) = url.host_str() else { return false; };
    let authority = url.port_or_known_default().map(|port| format!("{host}:{port}"));
    rules.split(';').map(str::trim).filter(|r| !r.is_empty()).any(|rule| {
        if rule.eq_ignore_ascii_case("<local>") {
            return !host.contains('.') && !host.contains(':');
        }
        // A protocol-qualified exception must apply only to that protocol.
        let rule = if let Some((scheme, rest)) = rule.split_once("://") {
            if !scheme.eq_ignore_ascii_case(url.scheme()) { return false; }
            rest
        } else { rule };
        wildcard(rule, host) || authority.as_deref().is_some_and(|value| wildcard(rule, value))
    })
}

pub(super) fn route(enabled: bool, server: &str, bypass: &str, url: &str) -> Result<Route> {
    if !enabled {
        return Ok(Route::Environment);
    }
    let url = Url::parse(url).context("更新地址无效")?;
    if bypasses(bypass, &url) {
        return Ok(Route::Direct);
    }
    let server = server.trim();
    if server.is_empty() {
        bail!("Windows 系统代理已启用，但未配置代理地址");
    }
    // Windows accepts either a shared proxy or protocol-specific endpoints,
    // e.g. http=127.0.0.1:7890;https=127.0.0.1:7897.
    let address = if server.contains('=') {
        let Some(address) = server.split(';').filter_map(|entry| entry.split_once('='))
            .find_map(|(scheme, value)| scheme.trim().eq_ignore_ascii_case(url.scheme()).then_some(value.trim()))
        else {
            return Ok(Route::Direct);
        };
        address
    } else {
        server
    };
    // ureq 2's HTTP CONNECT transport supports an ordinary HTTP proxy for
    // HTTPS destinations. Do not reinterpret unsupported protocols as HTTP,
    // or silently bypass an invalid configured proxy.
    let address = if address.contains("://") { address.to_owned() } else { format!("http://{address}") };
    let parsed = Url::parse(&address).ok();
    if !parsed.as_ref().is_some_and(|p| p.scheme() == "http" && p.host_str().is_some()
        && p.path() == "/" && p.query().is_none() && p.fragment().is_none()) {
        bail!("Windows 系统代理地址无效或协议不受支持");
    }
    ureq::Proxy::new(&address).map_err(|_| anyhow::anyhow!("Windows 系统代理地址无效"))?;
    Ok(Route::Proxy(address))
}

#[cfg(windows)]
pub(super) fn current_route(url: &str) -> Result<Route> {
    use std::ptr::null_mut;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut enabled = 0u32;
    let mut bytes = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), wide("ProxyEnable").as_ptr(),
            RRF_RT_REG_DWORD, null_mut(), (&mut enabled as *mut u32).cast(), &mut bytes)
    };
    // A missing ProxyEnable is equivalent to no manual system proxy.
    if status == 2 || (status == 0 && enabled == 0) {
        return Ok(Route::Environment);
    }
    if status != 0 {
        bail!("无法读取 Windows 系统代理配置");
    }
    let read_string = |name: &str| -> Result<String> {
        let mut value = vec![0u16; 16_384];
        let mut bytes = (value.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), wide(name).as_ptr(),
                RRF_RT_REG_SZ, null_mut(), value.as_mut_ptr().cast(), &mut bytes)
        };
        if status == 2 { return Ok(String::new()); }
        if status != 0 { bail!("无法读取 Windows 系统代理配置"); }
        let end = value.iter().position(|&c| c == 0).unwrap_or(value.len());
        String::from_utf16(&value[..end]).context("Windows 系统代理配置无效")
    };
    route(true, &read_string("ProxyServer")?, &read_string("ProxyOverride")?, url)
}

#[cfg(test)]
mod tests {
    use super::*;
    const ZIP: &str = "https://github.com/youareanimal/MyMoment/releases/download/v0.2.9.45/MyMoment-0.2.9.45-win64-portable.zip";
    const ASSET: &str = "https://release-assets.githubusercontent.com/package.zip";

    #[test]
    fn shared_proxy_is_used_for_zip_and_asset() {
        for url in [ZIP, ASSET] {
            assert_eq!(route(true, "127.0.0.1:7897", "<local>;localhost", url).unwrap(),
                Route::Proxy("http://127.0.0.1:7897".into()));
        }
    }

    #[test]
    fn explicit_system_proxy_receives_https_connect_for_both_hosts() {
        use std::{io::{Read, Write}, net::TcpListener, thread, time::{Duration, Instant}};
        for (url, expected) in [(ZIP, "github.com:443"), (ASSET, "release-assets.githubusercontent.com:443")] {
            let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
            let server = proxy.local_addr().unwrap().to_string();
            proxy.set_nonblocking(true).unwrap();
            let observed = thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(5);
                let mut stream = loop {
                    match proxy.accept() {
                        Ok((stream, _)) => break stream,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(Instant::now() < deadline, "configured proxy did not receive CONNECT");
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(e) => panic!("proxy listener: {e}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut one = [0];
                    stream.read_exact(&mut one).unwrap();
                    header.push(one[0]);
                    assert!(header.len() < 16_384);
                }
                // Deny the CONNECT locally: nothing goes out to GitHub and
                // no TLS trust or production URL checks are relaxed.
                stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                String::from_utf8(header).unwrap()
            });
            let agent = super::super::agent_for_route(Duration::from_secs(5), route(true, &server, "", url).unwrap()).unwrap();
            assert!(agent.get(url).call().is_err());
            let header = observed.join().unwrap();
            assert!(header.starts_with(&format!("CONNECT {expected} HTTP/1.1\r\n")), "{header}");
        }
    }

    #[test]
    fn protocol_specific_proxy_and_bypass() {
        let server = "http=127.0.0.1:7890;https=127.0.0.1:7897";
        assert_eq!(route(true, server, "", ZIP).unwrap(), Route::Proxy("http://127.0.0.1:7897".into()));
        assert_eq!(route(true, server, "HTTPS://*.GITHUBUSERCONTENT.COM:443", ASSET).unwrap(), Route::Direct);
        assert_eq!(route(true, server, "*.githubusercontent.com", ZIP).unwrap(), Route::Proxy("http://127.0.0.1:7897".into()));
        assert_eq!(route(true, "http=127.0.0.1:7890", "", ZIP).unwrap(), Route::Direct);
    }

    #[test]
    fn disabled_proxy_preserves_environment_and_invalid_proxy_fails() {
        assert_eq!(route(false, "127.0.0.1:7897", "", ZIP).unwrap(), Route::Environment);
        assert!(route(true, "", "", ZIP).is_err());
        assert!(route(true, "socks5://127.0.0.1:1080", "", ZIP).is_err());
        assert!(route(true, "https=", "", ZIP).is_err());
        assert!(route(true, "http://127.0.0.1:invalid", "", ZIP).is_err());
    }
}
