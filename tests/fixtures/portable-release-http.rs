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
        thread::spawn(move || {
            self.listener.set_nonblocking(true).unwrap();
            for (route,status,data,declared) in replies {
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
                write!(stream,"HTTP/1.1 {status}\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n").unwrap();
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
    discover(&client(),&format!("{base}/latest"),&format!("{base}/releases"),preview)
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
