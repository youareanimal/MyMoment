use super::{
    files::{Transaction, BINARIES},
    *,
};
use crate::upgrade::{self, BUILD_VERSION};
use anyhow::{bail, ensure, Context};
use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io::{self, BufRead, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0},
    System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    },
    UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK},
};

const PREFIX: &str = "mymoment-update-";
const ZIP: &str = "release.zip";
const HELPER: &str = "updater.exe";
const APP: &str = "MyMoment.exe";
const HANDOFF: &str = "MYMOMENT_PORTABLE_UPDATE_HANDOFF";
const READY: &str = "started";
const FINISHED: &str = "finished";
const ACCEPTED: &str = "mymoment-update-ready-v1";
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn install_dir(exe: &Path) -> Result<&Path> {
    ensure!(
        cfg!(target_arch = "x86_64") && exe.file_name() == Some(OsStr::new(APP)),
        "在线安装仅支持未改名的 Windows x64 便携版"
    );
    let folder = exe.parent().context("无法取得便携程序目录")?;
    ensure!(
        crate::safe_directory(folder)
            && BINARIES
                .iter()
                .all(|name| crate::regular(&folder.join(name))),
        "缺少便携版程序文件，请从 GitHub Releases 手动解压完整的版本"
    );
    Ok(folder)
}

pub fn support_error() -> Option<String> {
    std::env::current_exe()
        .context("无法读取当前程序位置")
        .and_then(|exe| install_dir(&exe).map(|_| ()))
        .err()
        .map(|e| e.to_string())
}

fn temp_root() -> Result<PathBuf> {
    let path = std::env::temp_dir();
    ensure!(crate::safe_directory(&path), "Windows 临时目录不可用");
    Ok(dunce::canonicalize(path)?)
}

fn job_name(path: &Path) -> Result<&str> {
    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .context("无效的更新临时目录")?;
    let suffix = name.strip_prefix(PREFIX).context("无效的更新临时目录")?;
    ensure!(
        (6..=24).contains(&suffix.len()) && suffix.bytes().all(|b| b.is_ascii_alphanumeric()),
        "无效的更新临时目录"
    );
    Ok(name)
}

fn job_from_env() -> Result<PathBuf> {
    let name = std::env::var_os(HANDOFF).context("无更新任务")?;
    let name = Path::new(&name);
    let valid = job_name(name)?;
    ensure!(name.as_os_str() == OsStr::new(valid), "无效的更新临时目录");
    let job = temp_root()?.join(valid);
    ensure!(crate::safe_directory(&job), "更新临时目录不存在");
    Ok(job)
}

pub struct PreparedUpdate {
    app: PathBuf,
    version: String,
    digest: String,
    job: tempfile::TempDir,
}

pub fn prepare(info: &upgrade::UpdateInfo, progress: &dyn Fn(upgrade::Progress)) -> Result<PreparedUpdate> {
    let app = std::env::current_exe()?;
    install_dir(&app)?;
    let job = tempfile::Builder::new()
        .prefix(PREFIX)
        .tempdir_in(temp_root()?)
        .context("无法创建更新临时目录")?;
    upgrade::download_verified(info, &job.path().join(ZIP), progress)?;
    Ok(PreparedUpdate { app, version: info.latest.clone(), digest: upgrade::expected_digest(info)?.to_owned(), job })
}
impl PreparedUpdate {
pub fn launch(self) -> Result<()> {
    let Self { app, version, digest, job } = self;
    let install = install_dir(&app)?;
    let helper = job.path().join(HELPER);
    fs::copy(install.join(HELPER), &helper).context("无法准备独立更新器")?;
    let mut child = Command::new(&helper)
        .arg(std::process::id().to_string())
        .arg(&app)
        .arg(&version)
        .arg(&digest)
        .current_dir(job.path())
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("无法启动独立更新器")?;
    let pipe = child.stdout.take().context("无法连接独立更新器")?;
    let (send, recv) = mpsc::channel();
    thread::spawn(move || {
        let mut line = String::new();
        let result = io::BufReader::new(pipe.take(2_048)).read_line(&mut line);
        let _ = send.send(result.map(|_| line));
    });
    match recv.recv_timeout(Duration::from_secs(45)) {
        Ok(Ok(message)) if message.trim() == ACCEPTED => {
            // The helper is now holding the real parent handle and can create
            // backups/replacements only after the main process has exited.
            let _ = job.keep();
            Ok(())
        }
        other => {
            let _ = child.kill();
            let _ = child.wait();
            match other {
                Ok(Ok(message)) if message.starts_with("error: ") => {
                    bail!("{}", message.trim_start_matches("error: ").trim())
                }
                _ => bail!("独立更新器未能完成准备，当前版本未退出"),
            }
        }
    }
}

}

struct RunningProcess(HANDLE);
impl RunningProcess {
    fn open(pid: u32, app: &Path) -> Result<Self> {
        let handle = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                pid,
            )
        };
        ensure!(
            !handle.is_null(),
            "无法等待原程序退出：{}",
            io::Error::last_os_error()
        );
        let p = Self(handle);
        let mut name = vec![0u16; 32_768];
        let mut len = name.len() as u32;
        ensure!(
            unsafe { QueryFullProcessImageNameW(handle, 0, name.as_mut_ptr(), &mut len) } != 0,
            "无法核对原程序的路径"
        );
        use std::os::windows::ffi::OsStringExt;
        let actual = PathBuf::from(std::ffi::OsString::from_wide(&name[..len as usize]));
        ensure!(
            dunce::canonicalize(actual)? == dunce::canonicalize(app)?,
            "原进程不是正在更新的便携程序"
        );
        Ok(p)
    }

    fn exited_within(&self, millis: u32) -> bool {
        unsafe { WaitForSingleObject(self.0, millis) == WAIT_OBJECT_0 }
    }
}

impl Drop for RunningProcess {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn lock_install(install: &Path) -> Result<File> {
    let path = install.join(".mymoment-update.lock");
    let file = match OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            ensure!(crate::regular(&path), "更新锁不是普通文件");
            OpenOptions::new().read(true).write(true).open(&path)?
        }
        Err(e) => return Err(e).context("无法锁定便携程序目录"),
    };
    file.try_lock().context("已有另一个更新任务在运行")?;
    Ok(file)
}

fn start(app: &Path, job: &Path) -> Result<Child> {
    Command::new(app)
        .current_dir(app.parent().context("应用目录不可用")?)
        .env(HANDOFF, job_name(job)?)
        .spawn()
        .context("新版本无法启动")
}

fn boot(app: &Path, job: &Path, version: &str) -> Result<()> {
    let mut child = start(app, job)?;
    let until = Instant::now() + Duration::from_secs(45);
    loop {
        if child.try_wait()?.is_some() {
            bail!("新版本在完成初始化前退出");
        }
        let ready = job.join(READY);
        if crate::regular(&ready)
            && File::open(&ready)
                .and_then(|f| {
                    let mut actual = String::new();
                    f.take(128).read_to_string(&mut actual).map(|_| actual)
                })
                .is_ok_and(|actual| actual == version)
        {
            return Ok(());
        }
        if Instant::now() >= until {
            // Wait for termination so the just-launched file can be restored.
            let _ = child.kill();
            let _ = child.wait();
            bail!("新版本未在限定时间内完成初始化");
        }
        thread::sleep(Duration::from_millis(100));
    }
}

pub fn acknowledge_startup() {
    let Ok(job) = job_from_env() else { return };
    let ready = job.join(READY);
    if let Ok(mut file) = OpenOptions::new().write(true).create_new(true).open(&ready) {
        let _ = file.write_all(BUILD_VERSION.as_bytes());
    }
    // The helper is itself running from this temporary directory. Remove that
    // copy only when Windows no longer has it open; never sweep other files.
    thread::spawn(move || {
        for _ in 0..150 {
            if !crate::regular(&job.join(FINISHED)) {
                thread::sleep(Duration::from_millis(400));
                continue;
            }
            let helper = job.join(HELPER);
            let gone = match fs::remove_file(&helper) {
                Ok(()) => true,
                Err(e) => e.kind() == io::ErrorKind::NotFound,
            };
            if gone {
                let _ = fs::remove_file(job.join(READY));
                let _ = fs::remove_file(job.join(ZIP));
                let _ = fs::remove_file(job.join(FINISHED));
                let _ = fs::remove_dir(&job);
                break;
            }
            thread::sleep(Duration::from_millis(400));
        }
    });
}

fn report(outcome: &Outcome) {
    let _ = (|| -> Result<()> {
        let home = crate::default_home()?;
        ensure!(crate::safe_directory(&home), "应用数据目录不可用");
        let mut file = tempfile::NamedTempFile::new_in(&home)?;
        serde_json::to_writer(file.as_file_mut(), outcome)?;
        file.as_file().sync_all()?;
        file.persist(home.join(RESULT_FILE))?;
        Ok(())
    })();
}

fn show_recovery_message(message: &str) {
    let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
    let title: Vec<u16> = "MyMoment 更新".encode_utf16().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        )
    };
}

pub fn apply_worker() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    ensure!(args.len() == 4, "无有效的更新任务");
    let pid = args[0].to_str().context("进程号无效")?.parse::<u32>()?;
    let app = PathBuf::from(&args[1]);
    let install = install_dir(&app)?;
    let version = args[2]
        .to_str()
        .and_then(upgrade::safe_version)
        .context("更新版本不合法")?;
    ensure!(
        upgrade::is_newer(version, BUILD_VERSION),
        "拒绝安装相同或更旧版本"
    );
    let checksum = args[3].to_str().context("SHA-256 无效")?;
    ensure!(
        upgrade::parse_digest(&format!("sha256:{checksum}")).as_deref() == Some(checksum),
        "SHA-256 无效"
    );

    let helper = std::env::current_exe()?;
    let job = helper.parent().context("更新临时目录不存在")?;
    job_name(job)?;
    ensure!(
        crate::safe_directory(job) && job.parent() == Some(temp_root()?.as_path()),
        "更新临时目录不合法"
    );
    let parent = RunningProcess::open(pid, &app)?;
    let _lock = lock_install(install)?;
    let zip = job.join(ZIP);
    let transaction = Transaction::prepare(install, &zip, version, checksum)?;
    let _ = fs::remove_file(zip);
    writeln!(io::stdout(), "{ACCEPTED}")?;
    io::stdout().flush()?;

    if !parent.exited_within(90_000) {
        report(&Outcome {
            success: false,
            message: "原程序未退出，未更改任何程序文件。".into(),
        });
        return Ok(());
    }
    match transaction.apply(|| boot(&app, job, version)) {
        Ok(()) => report(&Outcome {
            success: true,
            message: format!("已更新到 v{version}。"),
        }),
        Err(failure) => {
            let mut message = failure.message;
            if failure.safe_to_restart {
                if let Err(error) = start(&app, job) {
                    message.push_str(&format!(" 请手动重开原程序：{error:#}"));
                    show_recovery_message(&message);
                }
            } else {
                show_recovery_message(&message);
            }
            report(&Outcome {
                success: false,
                message,
            });
        }
    }
    let _ = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(job.join(FINISHED));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_a_real_windows_process_handle() {
        let exe = std::env::current_exe().unwrap();
        let running = RunningProcess::open(std::process::id(), &exe).unwrap();
        assert!(!running.exited_within(1));
        assert!(
            RunningProcess::open(std::process::id(), &exe.with_file_name("missing.exe")).is_err()
        );
    }
}
