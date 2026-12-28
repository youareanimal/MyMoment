// Included only by upgrade.rs under cfg(test). No production URL override.
use super::*;
use sha2::{Digest, Sha256};
use std::{io::{Read, Write}, net::TcpListener, sync::Mutex, thread, time::Duration};

struct TestServer { listener: TcpListener, base: String }
impl TestServer {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        Self { listener, base }
    }
    fn serve(self, replies: Vec<(&'static str, &'static str, Vec<u8>, usize)>) -> thread::JoinHandle<()> {
        self.serve_headers(replies.into_iter().map(|(route, status, data, declared)|
            (route, status, data, declared, String::new())).collect())
    }
    fn serve_headers(self, replies: Vec<(&'static str, &'static str, Vec<u8>, usize, String)>) -> thread::JoinHandle<()> {
        let replies = replies.into_iter().map(|(route, status, data, declared, headers)| {
            let head = format!("HTTP/1.1 {status}\r\nContent-Length: {declared}\r\nConnection: close\r\n{headers}\r\n");
            (route, head, data)
        }).collect();
        self.serve_wire(replies)
    }
    fn serve_wire(self, replies: Vec<(&'static str, String, Vec<u8>)>) -> thread::JoinHandle<()> {
        thread::spawn(move || {
            self.listener.set_nonblocking(true).unwrap();
            for (route, head, data) in replies {
                let deadline = std::time::Instant::now()+Duration::from_secs(10);
                let mut stream = loop { match self.listener.accept() {
                    Ok((stream,_)) => break stream,
                    Err(e) if e.kind()==std::io::ErrorKind::WouldBlock => {
                        assert!(std::time::Instant::now()<deadline,"fixture did not receive {route}");
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(e)=>panic!("fixture listener: {e}"),
                }};
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                stream.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut request=vec![];
                while !request.ends_with(b"\r\n\r\n") {
                    let mut byte=[0];stream.read_exact(&mut byte).unwrap();request.push(byte[0]);
                    assert!(request.len()<16_384);
                }
                let request=String::from_utf8(request).unwrap();
                assert!(request.starts_with(&format!("GET {route} HTTP/1.1\r\n")),"unexpected request: {request}");
                stream.write_all(head.as_bytes()).unwrap();
                for chunk in data.chunks(16_384) { if stream.write_all(chunk).is_err() { break; } }
            }
        })
    }
}
fn client()->ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).try_proxy_from_env(false).timeout(Duration::from_secs(5)).build()
}
fn fixture_release(tag:&str, preview:bool, payload:&[u8])->serde_json::Value {
    let asset=format!("MyMoment-{}-win64-portable.zip",tag.trim_start_matches('v'));
    serde_json::json!({
        "tag_name":tag,"draft":false,"prerelease":preview,"body":"local HTTP fixture",
        "assets":[{"name":asset,"state":"uploaded",
            "browser_download_url":format!("{RELEASES_PAGE}/download/{tag}/{asset}"),
            "size":payload.len(),"digest":format!("sha256:{}",hex::encode(Sha256::digest(payload)))}]
    })
}
fn fixture_discover(base:&str,preview:bool)->Result<UpdateInfo> {
    discover(&format!("{base}/latest"),&format!("{base}/releases"),preview)
}
#[test]
fn stable_and_preview_selection_and_stale_version() {
    let baseline=fixture_release(&format!("v{BUILD_VERSION}"),false,b"zip");
    let newer=fixture_release("v123.45.6.7",true,b"zip");
    let stable=fixture_release("v12.34.5.6",false,b"zip");
    let mut draft=fixture_release("v987.65.4.3",true,b"zip");
    draft["draft"]=serde_json::Value::Bool(true);
    let list=serde_json::to_vec(&vec![baseline.clone(),newer,stable,draft]).unwrap();
    let baseline=serde_json::to_vec(&baseline).unwrap();
    let host=TestServer::new();let base=host.base.clone();
    let job=host.serve(vec![("/latest","200 OK",baseline.clone(),baseline.len())]);
    let info=fixture_discover(&base,false).unwrap();job.join().unwrap();
    assert_eq!(info.latest,BUILD_VERSION);assert!(!info.available);
    let host=TestServer::new();let base=host.base.clone();
    let job=host.serve(vec![("/releases","200 OK",list.clone(),list.len())]);
    let info=fixture_discover(&base,true).unwrap();job.join().unwrap();
    assert!(info.available && info.prerelease);assert_eq!(info.latest,"123.45.6.7");
}
#[test]
fn no_stable_release_and_rate_limited_release_api_report_failures() {
    for status in ["404 Not Found","429 Too Many Requests"] {
        let host=TestServer::new();let base=host.base.clone();
        let job=host.serve(vec![("/latest",status,vec![],0)]);
        let err=fixture_discover(&base,false).unwrap_err().to_string();job.join().unwrap();
        if status.starts_with("404") { assert!(err.contains("正式版"),"{err}"); }
        else { assert!(err.contains("拒绝更新请求"),"{err}"); }
    }
}
fn zip_fixture()->Vec<u8> {
    let mut writer=zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options=zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for leaf in ["MyMoment.exe","moment-scan.exe","updater.exe"] {
        writer.start_file(format!("MyMoment-123.45.6.7-win64/{leaf}"),options).unwrap();
        writer.write_all(b"MZ fixture, not executable").unwrap();
        writer.write_all(&vec![0xAB;140_000]).unwrap();
    }
    writer.finish().unwrap().into_inner()
}
fn download_fixture(payload:&[u8], transmitted:Vec<u8>, declared:usize, wrong_hash:bool)->(Result<()>,Vec<(String,u64,u64)>,Vec<u8>) {
    let mut info=candidate(serde_json::from_value(fixture_release("v123.45.6.7",false,payload)).unwrap()).unwrap();
    assert!(info.available && info.install_error.is_none());
    let host=TestServer::new();info.download_url=format!("{}/package.zip",host.base);
    if wrong_hash { info.digest=Some("0".repeat(64)); }
    let job=host.serve(vec![("/package.zip","200 OK",transmitted,declared)]);
    let root=tempfile::tempdir().unwrap();let target=root.path().join("release.zip");let user=root.path().join("library.db");
    std::fs::write(&user,b"user data fixture").unwrap();
    let events=Mutex::new(vec![]);
    let result=download_with_client(|_| Ok(client()),&info,&target,&|p: Progress| events.lock().unwrap().push((p.phase.to_owned(),p.received,p.total)));
    job.join().unwrap();assert_eq!(std::fs::read(user).unwrap(),b"user data fixture");
    (result,events.into_inner().unwrap(),std::fs::read(target).unwrap_or_default())
}
#[test]
fn downloaded_zip_verified_exactly_and_reports_true_bytes() {
    let bytes=zip_fixture();let (result,progress,data)=download_fixture(&bytes,bytes.clone(),bytes.len(),false);
    result.unwrap();assert_eq!(data,bytes);
    let observed:Vec<_>=progress.iter().filter(|(p,_,_)|p=="downloading").collect();
    assert!(!observed.is_empty(),"{progress:?}");
    assert!(observed.iter().all(|(_,n,total)|*n<=*total && *total==bytes.len() as u64));
    assert!(observed.windows(2).all(|w|w[0].1<=w[1].1));
    assert_eq!(observed.last().unwrap().1,bytes.len() as u64);
    assert_eq!(progress.first().unwrap().0,"connecting");
    assert_eq!(progress.last().unwrap(),&("verifying".to_owned(),bytes.len() as u64,bytes.len() as u64));
}
#[test]
fn truncated_corrupt_or_oversized_http_body_never_succeeds() {
    let bytes=zip_fixture();let mut corrupt=bytes.clone();corrupt[10]^=1;
    let mut excess=bytes.clone();excess.push(0);
    for (body,len,hash) in [
        (bytes[..bytes.len()/2].to_vec(),bytes.len(),false),
        (bytes[..bytes.len()/2].to_vec(),bytes.len()/2,false),
        (corrupt,bytes.len(),false),(excess,bytes.len()+1,false),(bytes.clone(),bytes.len(),true)
    ] { assert!(download_fixture(&bytes,body,len,hash).0.is_err()); }
}

fn owned_notes(tag: &str, preview: bool, note: &str) -> serde_json::Value {
    let mut r = fixture_release(tag, preview, b"zip");
    r["body"] = note.into();
    r
}
fn ok_json(path: &'static str, value: &serde_json::Value) -> (&'static str, &'static str, Vec<u8>, usize) {
    let bytes = serde_json::to_vec(value).unwrap();
    let len = bytes.len();
    (path, "200 OK", bytes, len)
}

#[test]
fn range_notes_preserve_stable_target_sort_and_deduplicate_numeric_versions() {
    let latest = owned_notes("v999.0.0.40", false, "正式发布内容");
    let mut draft = owned_notes("v999.0.0.39", true, "草稿不应显示");
    draft["draft"] = true.into();
    let list = serde_json::json!([
        owned_notes("v999.0.0.9", true, "较早变更"),
        owned_notes("v999.0.0.41", true, "比目标更新"),
        owned_notes(&format!("v{BUILD_VERSION}"), false, "已安装，不应显示"),
        owned_notes("v0.0.0", false, "更早，不应显示"),
        owned_notes("not-a-version", false, "标签无效"),
        owned_notes("v999.0.0.10", true, "较新变更"),
        owned_notes("v999.0.0.10+duplicate", true, "同版本重复项"),
        owned_notes("v999.0.0.40+other", true, "不是所选目标"),
        owned_notes("v999.0.0.8", false, ""),
        draft
    ]);
    let host = TestServer::new(); let base = host.base.clone();
    let job = host.serve(vec![ok_json("/latest", &latest), ok_json("/releases", &list)]);
    let info = fixture_discover(&base, false).unwrap(); job.join().unwrap();
    assert_eq!(info.latest, "999.0.0.40");
    assert!(info.available && !info.prerelease && info.install_error.is_none());
    assert_eq!(info.notes,
        "v999.0.0.40（正式版）\n正式发布内容\n\nv999.0.0.10（预览版）\n较新变更\n\nv999.0.0.9（预览版）\n较早变更\n\nv999.0.0.8（正式版）\n该版本未填写更新说明。");
}

#[test]
fn optional_history_failure_does_not_block_stable_install_or_hide_target_notes() {
    let latest = owned_notes("v999.0.0.40", false, "可安装正式版");
    let host = TestServer::new(); let base = host.base.clone();
    let job = host.serve(vec![ok_json("/latest", &latest), ("/releases", "429 Too Many Requests", vec![], 0)]);
    let info = fixture_discover(&base, false).unwrap(); job.join().unwrap();
    assert_eq!(info.latest, "999.0.0.40");
    assert!(info.available && info.install_error.is_none());
    assert!(info.notes.contains("部分历史版本") && info.notes.contains("可安装正式版"));
}

#[test]
fn preview_reuses_first_page_and_shows_notes_from_second_page() {
    let old = owned_notes(&format!("v{BUILD_VERSION}"), false, "已安装");
    let mut page = vec![old; history::PER_PAGE];
    page[0] = owned_notes("v999.0.0.40", true, "目标预览");
    let next = serde_json::json!([owned_notes("v999.0.0.9", false, "第二页变更")]);
    let host = TestServer::new(); let base = host.base.clone();
    let job = host.serve(vec![
        ok_json("/releases", &serde_json::Value::Array(page)),
        ok_json("/releases?page=2", &next),
    ]);
    let info = fixture_discover(&base, true).unwrap(); job.join().unwrap();
    assert!(info.prerelease && info.available);
    assert_eq!(info.notes, "v999.0.0.40（预览版）\n目标预览\n\nv999.0.0.9（正式版）\n第二页变更");
}

fn future_reset(seconds: u64) -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + seconds
}
fn rejection(status: &'static str, headers: String, preview: bool) -> String {
    // Error bodies can contain IPs, authentication details and request IDs.
    // None should appear in the UI, even when a response itself is valid HTTP.
    let payload = b"rate limit exceeded for 192.0.2.42; token=never-display-this".to_vec();
    let len = payload.len();
    let host = TestServer::new(); let base = host.base.clone();
    let route = if preview { "/releases" } else { "/latest" };
    let job = host.serve_headers(vec![(route, status, payload, len, headers)]);
    let error = fixture_discover(&base, preview).unwrap_err().to_string();
    job.join().unwrap();
    assert!(!error.contains("192.0.2.42") && !error.contains("never-display-this"));
    error
}

#[test]
fn exhausted_core_limit_reports_quota_and_future_reset_for_both_channels() {
    for preview in [false, true] {
        let error = rejection("403 Forbidden", format!(
            "X-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Resource: core\r\nX-RateLimit-Reset: {}\r\n",
            future_reset(1200)
        ), preview);
        assert!(error.contains("HTTP 403") && error.contains("额度已用完") && error.contains("0/60"), "{error}");
        assert!(error.contains("预计恢复时间") && error.contains("本机时间") && error.contains("手动检查"), "{error}");
    }
}

#[test]
fn ordinary_forbidden_does_not_claim_quota_exhaustion_or_reset() {
    let error = rejection("403 Forbidden", format!(
        "X-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 17\r\nX-RateLimit-Reset: {}\r\n",
        future_reset(1200)
    ), false);
    assert!(error.contains("访问被拒绝") && error.contains("17/60"), "{error}");
    assert!(!error.contains("额度已用完") && !error.contains("预计恢复时间"), "{error}");
}

#[test]
fn requests_with_retry_after_report_temporary_limit_not_false_primary_exhaustion() {
    for status in ["403 Forbidden", "429 Too Many Requests"] {
        let error = rejection(status, "Retry-After: 120\r\nX-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 23\r\n".to_owned(), false);
        assert!(error.contains("频率限制") && error.contains("23/60") && error.contains("预计恢复时间"), "{error}");
        assert!(!error.contains("额度已用完"), "{error}");
    }
}

#[test]
fn malformed_or_missing_quota_and_reset_headers_are_not_trusted() {
    for headers in [
        "",
        "X-RateLimit-Remaining: 0\r\n",
        "X-RateLimit-Limit: invalid\r\nX-RateLimit-Remaining: 0\r\n",
        "X-RateLimit-Limit: 0\r\nX-RateLimit-Remaining: 0\r\n",
        "X-RateLimit-Limit: 60\r\nX-RateLimit-Limit: 61\r\nX-RateLimit-Remaining: 0\r\n",
        "X-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 61\r\n",
        "X-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Resource: search\r\n",
        "Retry-After: invalid\r\n"
    ] {
        let error = rejection("403 Forbidden", headers.to_owned(), false);
        assert!(error.contains("访问被拒绝") && !error.contains("额度已用完") && !error.contains("预计恢复时间"), "{headers}: {error}");
    }
    let error = rejection("403 Forbidden", "X-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: 1\r\n".to_owned(), false);
    assert!(error.contains("额度已用完") && error.contains("无法确认恢复时间"), "{error}");
    let error = rejection("429 Too Many Requests", "Retry-After: 18446744073709551615\r\n".to_owned(), false);
    assert!(error.contains("频率限制") && error.contains("无法确认恢复时间") && !error.contains("额度已用完"), "{error}");
}

#[test]
fn history_limit_preserves_verified_target_and_explains_partial_notes() {
    let latest = owned_notes("v999.0.0.40", false, "目标正式版");
    let (route, status, data, len) = ok_json("/latest", &latest);
    let host = TestServer::new(); let base = host.base.clone();
    let job = host.serve_headers(vec![
        (route, status, data, len, String::new()),
        ("/releases", "403 Forbidden", vec![], 0, format!("X-RateLimit-Limit: 60\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: {}\r\n", future_reset(1200)))
    ]);
    let info = fixture_discover(&base, false).unwrap(); job.join().unwrap();
    assert!(info.available && info.install_error.is_none());
    assert!(info.notes.contains("部分历史版本") && info.notes.contains("额度已用完") && info.notes.contains("预计恢复时间") && info.notes.contains("目标正式版"), "{}", info.notes);
}


#[test]
fn direct_checks_ignore_proxy_environment() {
    // Isolate environment changes to a child process: never mutate the test
    // runner's process-wide environment or the user's Windows registry.
    const CHILD: &str = "MYMOMENT_TEST_DIRECT_CHECK_CHILD";
    if std::env::var_os(CHILD).is_some() {
        // These exact-entrypoint fixtures collectively check /latest, /releases,
        // and history pagination with a configured but unusable proxy.
        range_notes_preserve_stable_target_sort_and_deduplicate_numeric_versions();
        preview_reuses_first_page_and_shows_notes_from_second_page();
        exhausted_core_limit_reports_quota_and_future_reset_for_both_channels();
        direct_query_failure_reports_manual_download_without_route_switch();
        return;
    }
    let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
    proxy.set_nonblocking(true).unwrap();
    let address = format!("http://{}", proxy.local_addr().unwrap());
    let mut command = std::process::Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", "upgrade::portable_release_http::direct_checks_ignore_proxy_environment", "--nocapture"])
        .env(CHILD, "1").env_remove("NO_PROXY").env_remove("no_proxy");
    for key in ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] {
        command.env(key, &address);
    }
    let output = command.output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success() && stdout.contains("running 1 test"),
        "{stdout}\n{}", String::from_utf8_lossy(&output.stderr));
    match proxy.accept() {
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {},
        _ => panic!("metadata check unexpectedly attempted to use a configured proxy"),
    }
}

#[test]
fn direct_query_failure_reports_manual_download_without_route_switch() {
    // ureq parses the completed status line before reading any headers. For
    // invalid status it may immediately close the socket. Send only the line,
    // without separate writes of headers the client will never read (on
    // Windows those later writes can fail with WSAECONNRESET).
    // Exercise the same fault repeatedly, including under the poisoned proxy
    // environment in direct_checks_ignore_proxy_environment. Server writes
    // and joins must still succeed, and each check must report the protocol
    // error rather than a generic transport failure or stale install offer.
    for _ in 0..16 {
        let host = TestServer::new(); let base = host.base.clone();
        let job = host.serve_wire(vec![("/latest", "HTTP/1.1 XYZ Invalid\r\n".to_owned(), vec![])]);
        let error = fixture_discover(&base, false).unwrap_err().to_string();
        job.join().unwrap();
        assert!(error.contains("直连 GitHub Releases 失败")
            && error.contains("服务端 HTTP 响应格式异常")
            && error.contains("手动下载完整便携包"), "{error}");
    }

    let host = TestServer::new(); let base = host.base.clone();
    let job = host.serve(vec![("/releases", "503 Service Unavailable", vec![], 0)]);
    let error = fixture_discover(&base, true).unwrap_err().to_string();
    job.join().unwrap();
    assert!(error.contains("直连 GitHub Releases 失败") && error.contains("HTTP 503"), "{error}");
}

fn local_connect_proxy(expected: &'static str) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap().to_string();
    listener.set_nonblocking(true).unwrap();
    let job = thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(std::time::Instant::now() < deadline, "download did not use its configured proxy");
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
        assert!(String::from_utf8_lossy(&header).starts_with(&format!("CONNECT {expected} HTTP/1.1\r\n")));
        // Stop before TLS or an external connection; all host/redirect trust
        // checks stay production-identical.
        stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
    });
    (address, job)
}

#[test]
fn zip_download_system_route_is_used_and_recomputed_on_validated_redirect() {
    let mut info = candidate(serde_json::from_value(fixture_release("v123.45.6.7", false, b"zip")).unwrap()).unwrap();
    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("release.zip");
    let (proxy, job) = local_connect_proxy("github.com:443");
    let system_client = |url: &str| agent_for_route(Duration::from_secs(5), system_proxy::route(true, &proxy, "", url)?);
    assert!(download_with_client(system_client, &info, &target, &|_| {}).is_err());
    job.join().unwrap();
    assert!(!target.exists());

    let host = TestServer::new();
    let base = host.base.clone();
    let (proxy, job) = local_connect_proxy("release-assets.githubusercontent.com:443");
    let first = format!("{base}/package.zip");
    let redirected = "https://release-assets.githubusercontent.com/package.zip";
    let redirect_server = host.serve_headers(vec![
        ("/package.zip", "302 Found", vec![], 0, format!("Location: {redirected}\r\n")),
    ]);
    info.download_url = first.clone();
    let calls = Mutex::new(Vec::new());
    assert!(download_with_client(|url| {
        calls.lock().unwrap().push(url.to_owned());
        // The first URL is bypassed, the allowed GitHub CDN redirect is proxied.
        agent_for_route(Duration::from_secs(5), system_proxy::route(true, &proxy, "127.0.0.1", url)?)
    }, &info, &target, &|_| {}).is_err());
    redirect_server.join().unwrap(); job.join().unwrap();
    assert_eq!(calls.into_inner().unwrap(), vec![first, redirected.to_owned()]);
    assert!(!target.exists());
}

#[test]
fn cloudbase_index_selects_channel_history_and_avoids_github_when_healthy() {
    let mut draft = owned_notes("v999.0.0.99", false, "draft");
    draft["draft"] = true.into();
    let mut list = serde_json::json!([draft, owned_notes("v999.0.0.49", true, "preview"),
        owned_notes("v999.0.0.48", false, "stable"), owned_notes("v999.0.0.35", false, "older")]);
    list[1]["published_at"]=chrono::Utc::now().to_rfc3339().into();
    for (preview, expected) in [(false,"999.0.0.48"), (true,"999.0.0.49")] {
        let host=TestServer::new(); let base=host.base.clone();
        let job=host.serve(vec![ok_json("/index",&list)]);
        let result=cloudbase::check_sources(|| cloudbase::discover(&format!("{base}/index"),preview),
            || panic!("healthy primary must not contact backup")).unwrap();
        job.join().unwrap(); assert_eq!(result.latest,expected); assert_eq!(result.source,"CloudBase");
        assert!(result.notes.contains("older") && !result.notes.contains("draft"));
        assert_eq!(result.notes.contains("preview"),preview);
    }
}

#[test]
fn invalid_mirror_index_uses_github_instead_of_unsafe_metadata() {
    let mut foreign=fixture_release("v999.0.0.49",false,b"zip");
    foreign["assets"][0]["browser_download_url"]="https://invalid.example/a.zip".into();
    let mut missing=foreign.clone(); missing["assets"][0]["digest"]=serde_json::Value::Null;
    for (status,raw) in [("200 OK",serde_json::to_vec(&vec![foreign]).unwrap()),
            ("200 OK",serde_json::to_vec(&vec![missing]).unwrap()),("200 OK",b"{".to_vec()),("404 Not Found",vec![])] {
        let host=TestServer::new();let base=host.base.clone();
        let latest=owned_notes(&format!("v{BUILD_VERSION}"),false,"verified");
        let n=raw.len();let job=host.serve(vec![("/index",status,raw,n),ok_json("/latest",&latest)]);
        let result=cloudbase::check_sources(|| cloudbase::discover(&format!("{base}/index"),false),
            || fixture_discover(&base,false)).unwrap(); job.join().unwrap();assert_eq!(result.source,"GitHub Releases");
    }
}

#[test]
fn cloudbase_zip_fallback_requires_verified_bytes_and_cleans_each_attempt() {
    let payload=b"fixture data";
    for (primary,backup,expect_success) in [
        (&payload[..],None,true), (&b"bad"[..],Some(&payload[..]),true), (&b"BAD DATA!!!!"[..],Some(&b"bad"[..]),false)
    ] {
        let host=TestServer::new();let base=host.base.clone();
        let mut replies=vec![("/mirror","200 OK",primary.to_vec(),primary.len())];
        if let Some(backup)=backup { replies.push(("/backup","200 OK",backup.to_vec(),backup.len())); }
        let job=host.serve(replies);
        let mut info=candidate(serde_json::from_value(fixture_release("v999.0.0.49",true,payload)).unwrap()).unwrap();
        info.download_url=format!("{base}/backup");
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("verified.zip");
        let result=download_from_sources(|_|Ok(client()),&info,&format!("{base}/mirror"),&path,&|_| {});
        job.join().unwrap();assert_eq!(result.is_ok(),expect_success);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(),usize::from(expect_success));
        if expect_success { assert_eq!(std::fs::read(path).unwrap(),payload); }
        else { let details=result.unwrap_err().to_string(); assert!(details.contains("CloudBase") && details.contains("GitHub Releases")); }
    }
}

#[test]
fn mirror_rejects_redirects_without_contacting_other_hosts_and_disallows_arbitrary_paths() {
    for unsafe_tag in ["../bad", "1.2.3/asset", "v1.2.3", "1.2.3?x", "1.2.3%2fpath"] {
        assert!(cloudbase::package_url(unsafe_tag).is_err());
    }
    let u=cloudbase::package_url("0.2.9.48").unwrap();
    assert!(u.ends_with("/mymoment-updates/v0.2.9.48/MyMoment-0.2.9.48-win64-portable.zip"));
    let host=TestServer::new();let base=host.base.clone();let payload=b"zip";
    let job=host.serve_headers(vec![("/mirror","302 Found",vec![],0,"Location: https://invalid.example/\r\n".into()),
        ("/backup","200 OK",payload.to_vec(),payload.len(),String::new())]);
    let mut info=candidate(serde_json::from_value(fixture_release("v999.0.0.49",false,payload)).unwrap()).unwrap();
    info.download_url=format!("{base}/backup"); let root=tempfile::tempdir().unwrap();
    let issued=Mutex::new(vec![]);
    download_from_sources(|u|{issued.lock().unwrap().push(u.to_string());Ok(client())}, &info,
        &format!("{base}/mirror"), &root.path().join("ok.zip"),&|_|{}).unwrap();
    job.join().unwrap(); assert_eq!(*issued.lock().unwrap(),vec![format!("{base}/mirror"),format!("{base}/backup")]);
}

#[test]
fn old_but_readable_index_recovers_newer_release_without_requiring_github() {
    let release = |v| candidate(serde_json::from_value(fixture_release(v, false,b"zip")).unwrap()).unwrap();
    for backup in [None,Some("v999.1.1.1"),Some("v999.1.1.3")] {
        let result=cloudbase::check_sources(||Ok((release("v999.1.1.2"),true)),
            ||backup.map(release).context("offline")).unwrap();
        assert_eq!(result.latest, if backup==Some("v999.1.1.3") {"999.1.1.3"} else {"999.1.1.2"});
    }
}
