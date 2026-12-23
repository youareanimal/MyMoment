#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(windows)]
mod explorer;
#[cfg(windows)]
mod native_context_menu;
#[cfg(windows)]
mod repair_ui;
mod clip_covers;

use anyhow::{ensure, Context, Result};
use moment::artwork::queue::{ArtResult, ArtworkQueue};
use moment::artwork_status::{RequestKey, Snapshot, StatusLedger};
use moment::*;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    http::{Request, Response},
    Manager,
};

struct Runtime {
    home: PathBuf,
    gate: Mutex<()>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    dirty: Arc<AtomicBool>,
    scan_phase: AtomicU8,
    thumbs: Arc<clip_covers::Covers>,
    update: Mutex<Option<upgrade::UpdateInfo>>,
    update_progress: Mutex<upgrade::Progress>,
    restarting: AtomicBool,
    #[cfg(windows)]
    duplicate_plan: Mutex<Option<duplicate_cleanup::Plan>>,
    #[cfg(windows)]
    repair_progress: Mutex<repair_ui::Progress>,
    #[cfg(windows)]
    repair_cancel: AtomicBool,
}
impl Runtime {
    fn reader(&self) -> Result<Connection> {
        let db = Connection::open_with_flags(
            self.home.join("library.db"),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        db.busy_timeout(Duration::from_secs(10))?;
        Ok(db)
    }
    fn watch(&self, db: &Connection) -> Result<usize> {
        let dirty = self.dirty.clone();
        let mut watch = notify::recommended_watcher(move |evt: notify::Result<notify::Event>| {
            if let Ok(e) = evt {
                if e.kind.is_access() {
                    return;
                }
                if e.paths.iter().any(|p| {
                    p.extension().is_none_or(|s| {
                        s.eq_ignore_ascii_case("mp4")
                            || s.eq_ignore_ascii_case("webm")
                            || s.eq_ignore_ascii_case("jpeg")
                    })
                }) {
                    dirty.store(true, Ordering::Release);
                }
            }
        })?;
        let mut failed = 0;
        let mut q = db.prepare("SELECT path FROM sources")?;
        for path in q.query_map([], |r| r.get::<_, String>(0))? {
            let p = PathBuf::from(path?);
            if safe_directory(&p) && watch.watch(&p, RecursiveMode::Recursive).is_err() {
                failed += 1
            }
        }
        let p = Environment::system()?.roaming.join("ACLOS/WonderfulDb");
        let lol = Environment::system()?
            .roaming
            .join("icreate-pc-lol/wonderfulDb");
        if safe_directory(&lol) && watch.watch(&lol, RecursiveMode::NonRecursive).is_err() {
            failed += 1;
        }
        if safe_directory(&p) && watch.watch(&p, RecursiveMode::NonRecursive).is_err() {
            failed += 1
        }
        for target in relocate::targets(db)? {
            if watch.watch(&target, RecursiveMode::NonRecursive).is_err() {
                failed += 1
            }
        }
        *self.watcher.lock().unwrap() = Some(watch);
        Ok(failed)
    }
    fn rescan(&self, db: &mut Connection) -> Result<Value> {
        struct Clear<'a>(&'a AtomicU8);
        impl Drop for Clear<'_>{fn drop(&mut self){self.0.store(0, Ordering::Release)}}
        let _reset=Clear(&self.scan_phase);
        let mut r = scan_progress(db, &Environment::system()?,|phase|self.scan_phase.store(phase,Ordering::Release))?;
        if r.pending > 0 {
            self.dirty.store(true, Ordering::Release)
        }
        if !matches!(self.watch(db), Ok(0)) {
            r.warnings.push("部分目录无法监控，仍可手动刷新".into())
        }
        Ok(serde_json::to_value(r)?)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Payload {
    op: String,
    ids: Vec<i64>,
    value: String,
}
fn invoke(rt: &Runtime, p: Payload) -> Result<Value> {
    let id = p.ids.first().copied().unwrap_or(0);
    let op = p.op.as_str();
    match op {
        "library" => return list_library(&rt.reader()?),
        #[cfg(windows)]
        "repairEngineStatus" => return Ok(json!(moov_repair::engine_status(&rt.home,&rt.reader()?))),
        #[cfg(windows)]
        "repairProgress" => return Ok(json!(*rt.repair_progress.lock().map_err(|_| anyhow::anyhow!("修复状态不可用"))?)),
        #[cfg(windows)]
        "repairCancel" => {
            if rt.repair_progress.lock().map_err(|_|anyhow::anyhow!("修复状态不可用"))?.stage!="idle" {
                rt.repair_cancel.store(true,Ordering::Release);
            }
            return Ok(json!(true));
        },
        "recordSettings" => return settings::overview(&Environment::system()?, &rt.reader()?),
        "updateStatus" => return Ok(json!({
            "current": upgrade::BUILD_VERSION,
            "lastResult": portable_update::last_result(&rt.home),
        })),
        "updateCheck" => {
            let mut selected = rt.update.try_lock().map_err(|_| anyhow::anyhow!("已有更新任务正在运行"))?;
            ensure!(!rt.restarting.load(Ordering::Acquire), "更新已经准备完毕");
            *selected = None;
            let info = upgrade::check(p.value == "preview")?;
            let response = serde_json::to_value(&info)?;
            *selected = Some(info);
            return Ok(response);
        }
        "updateProgress" => return Ok(json!(*rt.update_progress.lock().map_err(|_| anyhow::anyhow!("更新状态不可用"))?)),
        "updateInstall" => {
            let selected = rt.update.try_lock().map_err(|_| anyhow::anyhow!("已有更新任务正在运行"))?;
            ensure!(!rt.restarting.load(Ordering::Acquire), "更新已经准备完毕");
            let info = selected.as_ref().context("请先检查更新")?;
            ensure!(info.available && p.value == info.latest, "请选择刚检查到的更新版本");
            if let Some(error) = &info.install_error {
                anyhow::bail!("{error}");
            }
            let progress = |state| {
                if let Ok(mut value) = rt.update_progress.lock() {
                    *value = state;
                }
            };
            progress(upgrade::Progress::new("connecting", 0, info.size));
            let result = (|| -> Result<()> {
                // Download without blocking scanning, editing or reading the library.
                let prepared = portable_update::prepare(info, &progress)?;
                progress(upgrade::Progress::new("waiting", info.size, info.size));
                let _lock = rt.gate.lock().map_err(|_| anyhow::anyhow!("任务已中断"))?;
                ensure!(!rt.restarting.load(Ordering::Acquire), "更新已经准备完毕");
                // Only hand off to the verified helper after existing edits have finished.
                progress(upgrade::Progress::new("preparing", info.size, info.size));
                prepared.launch()?;
                rt.restarting.store(true, Ordering::Release);
                progress(upgrade::Progress::new("restart", info.size, info.size));
                Ok(())
            })();
            if result.is_err() { progress(upgrade::Progress::default()); }
            result?;
            return Ok(json!({"message": format!("v{} 已下载并校验，即将重启安装。", info.latest)}));
        }
        "scan_status" => return Ok(json!(rt.scan_phase.load(Ordering::Acquire))),
        "dirty" => return Ok(json!(rt.dirty.swap(false, Ordering::AcqRel))),
        "events" => return markers(&rt.reader()?, id),
        "show" => {
            #[cfg(windows)]
            {
                explorer::reveal(&verified(&rt.reader()?, id)?)?;
                return Ok(Value::Null);
            }
            #[cfg(not(windows))]
            anyhow::bail!("仅支持在 Windows 资源管理器中打开文件位置");
        }
        _ => (),
    }
    let _lock = rt.gate.lock().map_err(|_| anyhow::anyhow!("任务已中断"))?;
    ensure!(!rt.restarting.load(Ordering::Acquire), "MyMoment 正在重启以安装更新");
    let mut db = open(&rt.home)?;
    match op {
        "scan" => return rt.rescan(&mut db),
        #[cfg(windows)]
        "repairPreview" | "repairOutputDir" => {
            ensure!(p.ids.len()==1,"请选择一个修复结果");
            let selected=repair_ui::selections(&p.ids,&p.value)?;
            let path=moov_repair::result_path(&db,id,&selected[0].token)?;
            if op=="repairPreview" { explorer::play(&path)?; } else { explorer::reveal(&path)?; }
            return Ok(Value::Null);
        },
        #[cfg(windows)]
        "repairMoov" | "repairMoovBatch" => {
            let mut result=repair_ui::run(rt,&db,&p.ids,op=="repairMoovBatch")?;
            if result["items"].as_array().is_some_and(|items|items.iter().any(|i|i["status"]=="success")){
                if let Ok(report)=rt.rescan(&mut db){result["report"]=report;}else{result["scanWarning"]=json!("修复副本已保存，请手动同步录像库");}
            }
            return Ok(result);
        },
        #[cfg(windows)]
        "repairReplace" => {
            let selected=repair_ui::selections(&p.ids,&p.value)?;
            let mut result=repair_ui::replace_selected(&db,&selected)?;
            if result["items"].as_array().is_some_and(|items|items.iter().any(|i|i["replaced"]==true)){
                if let Ok(report)=rt.rescan(&mut db){result["report"]=report;}else{result["scanWarning"]=json!("替换完成，请手动同步录像库");}
            }
            return Ok(result);
        },
        #[cfg(windows)]
        "repairImport" => {
            let selected=repair_ui::selections(&p.ids,&p.value)?;
            if rfd::MessageDialog::new().set_title("加入修复副本")
                .set_description("仅收录所选已验证修复录像，不会新增整个目录的扫描，也不替换或删除原件。")
                .set_buttons(rfd::MessageButtons::YesNo).show()!=rfd::MessageDialogResult::Yes{return Ok(Value::Null);}
            let mut items=vec![];
            for item in &selected {
                let id=item.id;
                match moov_repair::import_recovered(&db,id,&item.token){
                    Ok(path)=>items.push(json!({"id":id,"name":path.file_name().unwrap_or_default().to_string_lossy(),"status":"success","detail":"已登记精确修复副本，保留原件","imported":true})),
                    Err(e)=>items.push(json!({"id":id,"name":format!("录像 #{id}"),"status":"failed","detail":format!("{e:#}")})),
                }
            }
            let n=items.iter().filter(|i|i["imported"]==true).count();
            let message=format!("加入录像库：{n}/{} 条",items.len());
            let mut result=json!({"message":message,"items":items});
            if n>0 { if let Ok(report)=rt.rescan(&mut db){result["report"]=report;}else{result["scanWarning"]=json!("已登记修复副本，请手动同步录像库");} }
            return Ok(result);
        },
        #[cfg(windows)]
        "repairEngineConfigure" => {
            let Some(folder)=rfd::FileDialog::new().set_title("选择已安装 untrunc.exe 及其 DLL 所在目录").pick_folder() else {
                return Ok(Value::Null);
            };
            let compatible=moov_repair::configure_engine(&db,&folder)?;
            return Ok(json!({"message":if compatible {"已校验已有的修复引擎，无需重复下载"}else{"发现已有引擎，但版本或文件未通过兼容校验。不会执行此引擎，可在修复时下载可信版本。"}}));
        }
        #[cfg(windows)]
        "repairEngineRemove" => {
            if rfd::MessageDialog::new().set_title("卸载录像修复引擎？")
                .set_description("仅删除本应用下载的 untrunc 引擎缓存。不会删除任何录像或修复结果；下次使用可重新下载。")
                .set_buttons(rfd::MessageButtons::YesNo).show() != rfd::MessageDialogResult::Yes {
                return Ok(Value::Null);
            }
            moov_repair::remove_engine(&rt.home)?;
            return Ok(json!({"message":"修复引擎已卸载，录像保留"}));
        }
        "duplicates" => return find_duplicates(&mut db),
        #[cfg(windows)]
        "duplicatePlan" => {
            let mut slot=rt.duplicate_plan.lock().map_err(|_|anyhow::anyhow!("任务已中断"))?;
            *slot=None;
            let plan=duplicate_cleanup::plan(&db)?;
            let response=serde_json::to_value(&plan)?;
            if plan.files>0{*slot=Some(plan);}
            return Ok(response);
        }
        #[cfg(windows)]
        "duplicateCancel" => {
            *rt.duplicate_plan.lock().map_err(|_|anyhow::anyhow!("任务已中断"))?=None;
            return Ok(Value::Null);
        }
        #[cfg(windows)]
        "duplicateExecute" => {
            let plan=rt.duplicate_plan.lock().map_err(|_|anyhow::anyhow!("任务已中断"))?.take().context("请先生成并审核清理计划")?;
            let description=format!("仅处理刚刚审阅的 {} 条重复录像，每组保留至少一份。文件变化时跳过。只移到 Windows 回收站，不永久删除。是否继续？",plan.files);
            if rfd::MessageDialog::new().set_title("确认自动清理重复录像").set_description(description)
                .set_level(rfd::MessageLevel::Warning).set_buttons(rfd::MessageButtons::YesNo).show()!=rfd::MessageDialogResult::Yes{return Ok(Value::Null);}
            let items=duplicate_cleanup::execute(&db,plan,explorer::recycle_only);
            rt.dirty.store(true,Ordering::Release);
            return Ok(json!({"items":items}));
        }
        "relocate" | "undoMove" => {
            ensure!(p.ids.len() == 1, "一次只处理一个目录");
            let plan = if op == "relocate" {
                let Some(target) = rfd::FileDialog::new()
                    .set_title("选择存放录像的本地目标位置")
                    .pick_folder()
                else {
                    return Ok(Value::Null);
                };
                Some(relocate::plan(&db, id, &target)?)
            } else {
                None
            };
            let message = match &plan {
                Some(plan) => plan.describe(),
                None => relocate::describe_restore(&db, id)?,
            };
            let yes = rfd::MessageDialog::new()
                .set_title("确认整目录操作")
                .set_level(rfd::MessageLevel::Warning)
                .set_buttons(rfd::MessageButtons::YesNo)
                .set_description(message)
                .show();
            if yes != rfd::MessageDialogResult::Yes {
                return Ok(Value::Null);
            }
            let result = match plan {
                Some(plan) => relocate::execute(&db, plan),
                None => relocate::restore(&db, id),
            };
            rt.dirty.store(true, Ordering::Release);
            let msg = result?;
            let report = rt.rescan(&mut db)?;
            return Ok(json!({"message":msg,"report":report}));
        }
        "source" | "archiveDir" | "export" => {
            let Some(path) = rfd::FileDialog::new()
                .set_title(match op {
                    "source" => "选择本地录像目录",
                    "archiveDir" => "设置副本归档目录",
                    _ => "将所选录像复制到",
                })
                .pick_folder()
            else {
                return Ok(Value::Null);
            };
            ensure!(safe_directory(&path), "仅支持本地普通文件夹");
            if op == "source" {
                add_source(&db, &p.value, &path)?;
                return rt.rescan(&mut db);
            }
            if op == "archiveDir" {
                ensure!(
                    output_directory(&path),
                    "请使用游戏与配置目录以外的本地文件夹"
                );
                db.execute(
                    "INSERT OR REPLACE INTO preferences VALUES('archive',?1)",
                    [path.to_string_lossy()],
                )?;
            } else {
                return Ok(json!(copy_batch(&db, &p.ids, &path, false)?));
            }
        }
        "archive" => {
            let path: String = db
                .query_row(
                    "SELECT value FROM preferences WHERE key='archive'",
                    [],
                    |r| r.get(0),
                )
                .context("请先在设置中心选择归档目录")?;
            return Ok(json!(copy_batch(&db, &p.ids, Path::new(&path), true)?));
        }
        "removeSource" => {
            db.execute("DELETE FROM sources WHERE path=?1 AND manual=1", [&p.value])?;
            return rt.rescan(&mut db);
        }
        #[cfg(windows)]
        "trash" => {
            let items=duplicate_cleanup::manual_plan(&db,&p.ids)?;
            let description=format!("将以下 {} 条原始录像移到 Windows 回收站。官方录像列表可能失效；取消时不会删除。\n\n{}",items.len(),items.iter().map(|v|v.path.display().to_string()).collect::<Vec<_>>().join("\n"));
            if rfd::MessageDialog::new().set_title("确认移除原始视频？").set_level(rfd::MessageLevel::Warning)
                .set_description(description).set_buttons(rfd::MessageButtons::YesNo).show()!=rfd::MessageDialogResult::Yes{return Ok(Value::Null);}
            let outcomes=duplicate_cleanup::manual_execute(&db,items,explorer::recycle_only);
            rt.dirty.store(true,Ordering::Release);
            return Ok(json!({"items":outcomes}));
        }
        _ => edit(&mut db, &p.ids, op, &p.value)?,
    }
    Ok(json!(true))
}
#[tauri::command]
async fn action(app: tauri::AppHandle, state: tauri::State<'_, Arc<Runtime>>, payload: Payload) -> Result<Value, String> {
    let rt = state.inner().clone();
    let should_exit = payload.op == "updateInstall";
    let result = tauri::async_runtime::spawn_blocking(move || invoke(&rt, payload).map_err(|e| format!("{e:#}")))
        .await
        .map_err(|e| e.to_string())??;
    if should_exit {
        // Only a successfully prepared native handoff can reach this exit.
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(750));
            app.exit(0);
        });
    }
    Ok(result)
}
fn interval(range: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let (a, b) = range.strip_prefix("bytes=")?.split_once('-')?;
    let start = if a.is_empty() {
        total.saturating_sub(b.parse().ok()?)
    } else {
        a.parse().ok()?
    };
    let end = if b.is_empty() || a.is_empty() {
        total - 1
    } else {
        b.parse::<u64>().ok()?.min(total - 1)
    };
    (start <= end).then_some((start, end.min(start.saturating_add(4 * 1024 * 1024 - 1))))
}
fn serve(rt: &Runtime, req: Request<Vec<u8>>) -> Result<Response<Vec<u8>>> {
    ensure!(matches!(req.method().as_str(), "HEAD" | "GET"), "method");
    let (kind, key) = req
        .uri()
        .path()
        .trim_start_matches('/')
        .split_once('/')
        .context("route")?;
    let id = key.parse::<i64>()?;
    let db = rt.reader()?;
    let p = verified(&db, id)?;
    let mut b = Response::builder()
        .header("Access-Control-Allow-Origin", "http://tauri.localhost")
        .header("X-Content-Type-Options", "nosniff");
    ensure!(kind == "video", "route");
    drop(db);
    let mut f = File::open(&p)?;
    let total = f.metadata()?.len();
    let mime = if p.extension().unwrap().eq_ignore_ascii_case("webm") {
        "video/webm"
    } else {
        "video/mp4"
    };
    b = b
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store");
    if req.method() == "HEAD" {
        return Ok(b.header("Content-Length", total).body(vec![])?);
    }
    let range = req
        .headers()
        .get("Range")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("bytes=0-");
    let Some((a, z)) = interval(range, total) else {
        return Ok(b
            .status(416)
            .header("Content-Range", format!("bytes */{total}"))
            .body(vec![])?);
    };
    f.seek(SeekFrom::Start(a))?;
    let mut chunk = vec![0; (z - a + 1) as usize];
    f.read_exact(&mut chunk)?;
    Ok(b.status(206)
        .header("Content-Range", format!("bytes {a}-{z}/{total}"))
        .header("Content-Length", chunk.len())
        .body(chunk)?)
}

// Only a bounded, ordinary optional file next to the portable executable.
#[tauri::command]
fn appearance_config() -> std::result::Result<Option<String>, String> {
    const MAX: u64 = 2_000_000;
    let path = std::env::current_exe()
        .map_err(|_| "无法定位程序。")?
        .with_file_name("MyMoment-appearance.json");
    let metadata = match std::fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取随程序保存的外观配置。".into()),
    };
    if !metadata.is_file() || metadata.len() > MAX {
        return Err("外观配置不是普通文件，或超过 2 MB。".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("不读取配置的重解析文件。".into());
        }
    }
    let mut data = Vec::with_capacity(metadata.len() as usize);
    File::open(&path)
        .map_err(|_| "无法打开外观配置。")?
        .take(MAX + 1)
        .read_to_end(&mut data)
        .map_err(|_| "无法读取外观配置。")?;
    if data.len() as u64 > MAX {
        return Err("外观配置超过 2 MB。".into());
    }
    String::from_utf8(data)
        .map(Some)
        .map_err(|_| "外观配置不是 UTF-8。".into())
}

fn request_status(status: u16) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Cache-Control", "no-store")
        .body(Vec::new())
        .expect("fixed HTTP response")
}

fn art_response(result: ArtResult, head: bool) -> Response<Vec<u8>> {
    let bytes = match result {
        ArtResult::Found(bytes) => bytes,
        ArtResult::Missing => return request_status(404),
        ArtResult::Busy => return request_status(503),
    };
    let Some(mime) = artwork::image_mime(&bytes) else {
        return request_status(404);
    };
    Response::builder()
        .header("Content-Type", mime)
        .header("Content-Length", bytes.len())
        .header("Cache-Control", "private, max-age=3600")
        .header("X-Content-Type-Options", "nosniff")
        .body(if head { Vec::new() } else { Arc::unwrap_or_clone(bytes) })
        .expect("fixed artwork response")
}

#[cfg(windows)]
fn square_window_corners(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let preference = DWMWCP_DONOTROUND;
    // Windows 11 rounds every top-level frame by default, even when the
    // WebView and CSS are square. Ask DWM to keep the real window square.
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            (&preference as *const i32).cast::<c_void>(),
            std::mem::size_of_val(&preference) as u32,
        );
    }
}

#[cfg(not(windows))]
fn square_window_corners(_window: &tauri::WebviewWindow) {}

fn main() {
    #[cfg(not(feature = "smoke"))]
    let home = default_home().expect("无法获取用户目录");
    #[cfg(feature = "smoke")]
    let home = std::env::var_os("MOMENT_TEST_HOME")
        .map(PathBuf::from)
        .expect("MOMENT_TEST_HOME");
    let state = Arc::new(Runtime {
        home: home.clone(),
        gate: Mutex::new(()),
        watcher: Mutex::new(None),
        dirty: Arc::new(AtomicBool::new(false)),
        scan_phase: AtomicU8::new(0),
        thumbs: Arc::new(clip_covers::Covers::default()),
        update: Mutex::new(None),
        update_progress: Mutex::new(upgrade::Progress::default()),
        restarting: AtomicBool::new(false),
        #[cfg(windows)]
        duplicate_plan: Mutex::new(None),
        #[cfg(windows)]
        repair_progress: Mutex::new(repair_ui::Progress::default()),
        #[cfg(windows)]
        repair_cancel: AtomicBool::new(false),
    });
    let media_state = state.clone();
    let artwork = Arc::new(artwork::ArtworkCache::new(&home));
    // Keep both artwork stages outside the shared media/IPC blocking pool.
    let artwork_statuses = Arc::new(StatusLedger::default());
    let lol_art = ArtworkQueue::new(artwork.clone(), "lol", artwork_statuses.clone());
    let val_art = ArtworkQueue::new(artwork.clone(), "val", artwork_statuses.clone());
    let builder = tauri::Builder::default()
        .manage(state)
        .manage(artwork_statuses)
        .manage(artwork)
        .register_asynchronous_uri_scheme_protocol("moment", move |_ctx, req, resp| {
            if let Some(key) = req
                .uri()
                .path()
                .trim_start_matches('/')
                .strip_prefix("art/")
            {
                let head = req.method().as_str() == "HEAD";
                if !head && req.method().as_str() != "GET" {
                    resp.respond(request_status(404));
                    return;
                }
                let local_only = req.uri().query()
                    .is_some_and(|query| query.split('&').any(|pair| pair == "local=1"));
                let queue = if artwork::is_val_key(key) { &val_art } else { &lol_art };
                let request = (!head).then(|| RequestKey::from_uri(key, req.uri().query())).flatten();
                let online = !head && !local_only && !cfg!(feature = "smoke");
                let reload = req.uri().query().is_some_and(|query| query.split('&').any(|pair| pair == "reload=1"));
                let reply = move |result| resp.respond(art_response(result, head));
                if reload { queue.submit_reload(key, online, request, reply); }
                else { queue.submit_tracked(key, online, request, reply); }
                return;
            }
            if req.uri().path().starts_with("/cover/") {
                let rt = media_state.clone();
                tauri::async_runtime::spawn(async move {
                    let out = clip_covers::respond(rt, req).await.unwrap_or_else(|_| request_status(404));
                    resp.respond(out);
                });
                return;
            }
            let rt = media_state.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let out = serve(&rt, req).unwrap_or_else(|_| request_status(404));
                resp.respond(out);
            });
        })
        .setup(move |app| {
            open(&home)?;
            let win = app.get_webview_window("main").unwrap();
            #[cfg(windows)]
            native_context_menu::install(&win);
            #[cfg(not(feature = "smoke"))]
            {
                win.show()?;
                square_window_corners(&win);
                portable_update::acknowledge_startup();
            }
            #[cfg(feature = "smoke")]
            {
                let _ = win;
            }
            Ok(())
        });
    #[cfg(not(feature = "smoke"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        action,
        artwork_status,
        preview_skin_label,
        artwork_reload,
        appearance_config
    ]);
    #[cfg(feature = "smoke")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        action,
        artwork_status,
        preview_skin_label,
        artwork_reload,
        finish_test,
        appearance_config
    ]);
    builder
        .run(tauri::generate_context!())
        .expect("无法启动 MyMoment");
}
#[tauri::command]
async fn preview_skin_label(cache: tauri::State<'_, Arc<artwork::ArtworkCache>>, skin_id: i64, local_only: bool) -> Result<Option<String>, String> {
    let cache = cache.inner().clone();
    tauri::async_runtime::spawn_blocking(move || cache.preview_skin_label(skin_id, local_only || cfg!(feature = "smoke")))
        .await.map_err(|_| "皮肤名称暂时不可用".to_owned())
}
#[tauri::command]
fn artwork_reload(state: tauri::State<'_, Arc<StatusLedger>>, request: RequestKey) -> bool {
    !cfg!(feature = "smoke") && artwork::is_accepted(&request.key) && state.permit_reload(&request)
}
#[tauri::command]
fn artwork_status(state: tauri::State<'_, Arc<StatusLedger>>, requests: Vec<RequestKey>) -> Vec<Snapshot> {
    state.snapshots(&requests)
}
#[cfg(feature = "smoke")]
#[tauri::command]
fn finish_test(app: tauri::AppHandle, state: tauri::State<'_, Arc<Runtime>>, results: Value) {
    let _ = std::fs::write(state.home.join("smoke.json"), results.to_string());
    app.exit(0);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn byte_ranges() {
        assert_eq!(interval("bytes=100-200", 200), Some((100, 199)));
        assert_eq!(interval("bytes=-20", 200), Some((180, 199)));
        assert_eq!(interval("bytes=0-", 10_000_000_000), Some((0, 4194303)));
        assert_eq!(interval("bytes=42-25", 200), None);
        assert_eq!(interval("bytes=200-", 200), None);
    }
}
