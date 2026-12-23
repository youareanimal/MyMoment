//! Reveal an already verified local video in Explorer (Windows desktop only).
use anyhow::{ensure, Context, Result};
use std::{
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr::{null_mut, NonNull},
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::{Interface, PCWSTR},
    Win32::{
        Foundation::HWND,
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IServiceProvider,
                CLSCTX_ALL, COINIT_APARTMENTTHREADED,
            },
            Variant::{VARIANT, VT_I4},
        },
        UI::{
            Shell::{
                Common::ITEMIDLIST, IFolderView2, ILIsEqual, IPersistFolder2, IShellBrowser, ShellExecuteW,
                IShellItem, IShellWindows, SHCreateItemFromIDList, SHOpenFolderAndSelectItems,
                SHParseDisplayName, SID_STopLevelBrowser, ShellWindows, SICHINT_CANONICAL,
            },
            WindowsAndMessaging::{
                GetAncestor, GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId,
                IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindowAsync, GA_ROOT,
                SW_RESTORE, SW_SHOWNORMAL,
            },
        },
    },
};

struct Apartment;
impl Apartment {
    fn enter() -> Result<Self> {
        // Every successful CoInitializeEx (including S_FALSE) must be balanced on this thread.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
            .ok()
            .context("无法初始化 Windows Shell")?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct Pidl(NonNull<ITEMIDLIST>);
impl Pidl {
    fn parse(path: &Path) -> Result<Self> {
        let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        ensure!(!wide.contains(&0), "路径无效");
        wide.push(0);
        let mut result = null_mut();
        unsafe { SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut result, 0, None) }
            .context("资源管理器无法识别路径")?;
        NonNull::new(result)
            .map(Self)
            .context("资源管理器没有返回路径")
    }
}
impl Drop for Pidl {
    fn drop(&mut self) {
        // Shell APIs hand ownership of absolute PIDLs to the caller, using the COM allocator.
        unsafe { CoTaskMemFree(Some(self.0.as_ptr().cast())) };
    }
}

fn foreground_requester() -> Option<HWND> {
    let window = unsafe { GetForegroundWindow() };
    let mut pid = 0;
    if !window.0.is_null() {
        unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    }
    (pid == std::process::id()).then_some(window)
}

fn is_explorer_frame(hwnd: HWND) -> bool {
    let mut name = [0u16; 32];
    let len = unsafe { GetClassNameW(hwnd, &mut name) };
    len > 0
        && matches!(
            String::from_utf16_lossy(&name[..len as usize]).as_str(),
            "CabinetWClass" | "ExploreWClass"
        )
}

fn shell_window_at(windows: &IShellWindows, index: i32) -> windows::core::Result<IShellBrowser> {
    // VT_I4 owns no resources. Keep the VARIANT on this stack for the call.
    let mut index_arg = VARIANT::default();
    unsafe {
        let v = &mut *index_arg.Anonymous.Anonymous;
        v.vt = VT_I4;
        v.Anonymous.lVal = index;
        let dispatch = windows.Item(&index_arg)?;
        let services: IServiceProvider = dispatch.cast()?;
        services.QueryService(&SID_STopLevelBrowser)
    }
}

fn matching_frame(browser: &IShellBrowser, folder: &Pidl, file: &IShellItem) -> Option<HWND> {
    unsafe {
        // Use the active, visible view, not a window title or an inactive Explorer tab.
        let view = browser.QueryActiveShellView().ok()?;
        let child = view.GetWindow().ok()?;
        let top = GetAncestor(child, GA_ROOT);
        if !IsWindowVisible(child).as_bool() || !is_explorer_frame(top) {
            return None;
        }
        let files: IFolderView2 = view.cast().ok()?;
        let location: IPersistFolder2 = files.GetFolder().ok()?;
        let current = Pidl(NonNull::new(location.GetCurFolder().ok()?)?);
        if !ILIsEqual(folder.0.as_ptr(), current.0.as_ptr()).as_bool() {
            return None;
        }
        let selected = files.GetSelection(false).ok()?;
        (selected.GetCount().ok()? == 1
            && selected
                .GetItemAt(0)
                .ok()?
                .Compare(file, SICHINT_CANONICAL.0 as u32)
                .ok()?
                == 0)
            .then_some(top)
    }
}

fn try_foreground(requester: HWND, start: Instant, folder: &Pidl, file: &IShellItem) {
    const WAIT: Duration = Duration::from_millis(1_400);
    let Ok(shell) =
        (unsafe { CoCreateInstance::<_, IShellWindows>(&ShellWindows, None, CLSCTX_ALL) })
    else {
        return;
    };
    while start.elapsed() < WAIT && unsafe { GetForegroundWindow() } == requester {
        for i in (0..unsafe { shell.Count() }.unwrap_or(0)).rev() {
            if start.elapsed() >= WAIT || unsafe { GetForegroundWindow() } != requester {
                return;
            }
            let Some(target) = shell_window_at(&shell, i)
                .ok()
                .and_then(|browser| matching_frame(&browser, folder, file))
            else {
                continue;
            };
            if start.elapsed() < WAIT
                && unsafe { GetForegroundWindow() } == requester
                && is_explorer_frame(target)
            {
                unsafe {
                    if IsIconic(target).as_bool() {
                        let _ = ShowWindowAsync(target, SW_RESTORE);
                    }
                    // Windows may refuse focus even for this recent click. Opening/selection
                    // already succeeded; don't retry or change system focus settings.
                    let _ = SetForegroundWindow(target);
                }
            }
            return;
        }
        thread::sleep(Duration::from_millis(45));
    }
}

fn reveal_via_shell(path: &Path) -> Result<()> {
    let start = Instant::now();
    let requester = foreground_requester();
    let _apartment = Apartment::enter()?;
    let item = Pidl::parse(path)?;
    // With zero child PIDLs, the Shell selects this full item in its parent folder.
    unsafe { SHOpenFolderAndSelectItems(item.0.as_ptr(), None, 0) }.context("无法打开文件位置")?;
    if let Some(requester) = requester.filter(|&hwnd| unsafe { GetForegroundWindow() } == hwnd) {
        // Shell may already have activated the target. Never follow with a focus request
        // when the user has switched away, or if we cannot verify the exact selection.
        if let (Some(folder), Ok(selected_item)) =
            (path.parent().and_then(|p| Pidl::parse(p).ok()), unsafe {
                SHCreateItemFromIDList::<IShellItem>(item.0.as_ptr())
            })
        {
            try_foreground(requester, start, &folder, &selected_item);
        }
    }
    Ok(())
}

pub fn reveal(path: &Path) -> Result<()> {
    if let Err(native_error) = reveal_via_shell(path) {
        // Keep the previous selection behavior if Shell COM is unavailable.
        let explorer = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .context("Windows 目录不可用")?
            .join("explorer.exe");
        std::process::Command::new(explorer)
            .arg("/select,")
            .arg(path)
            .spawn()
            .with_context(|| format!("无法打开文件位置（{native_error:#}）"))?;
    }
    Ok(())
}


// Called only with a fingerprint-verified local recovered MP4 after explicit UI action.
pub fn play(path:&Path)->Result<()> {
    let _apartment=Apartment::enter()?;
    let mut wide:Vec<u16>=path.as_os_str().encode_wide().collect();
    ensure!(!wide.contains(&0),"修复录像路径无效");
    wide.push(0);
    let result=unsafe {ShellExecuteW(None,windows::core::w!("open"),PCWSTR(wide.as_ptr()),PCWSTR::null(),PCWSTR::null(),SW_SHOWNORMAL)};
    ensure!(result.0 as isize>32,"无法通过系统播放器打开修复录像");
    Ok(())
}

// Force the modern Shell recycle operation; never fall back to remove_file or
// the legacy permanent-delete API. A rejected, cancelled or unavailable bin
// is a failure/skip. Keep the native destructive-action warning enabled.
pub fn recycle_only(path: &Path) -> Result<()> {
    use windows::Win32::UI::Shell::{IFileOperation, IFileOperationProgressSink, FileOperation, FILEOPERATION_FLAGS};
    let _apartment = Apartment::enter()?;
    let pidl = Pidl::parse(path)?;
    unsafe {
        let item = SHCreateItemFromIDList::<IShellItem>(pidl.0.as_ptr())?;
        let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
        // FOF_ALLOWUNDO | FOFX_RECYCLEONDELETE | FOF_WANTNUKEWARNING.
        // Do not use FOF_NOCONFIRMATION, and do not suppress Shell warnings.
        operation.SetOperationFlags(FILEOPERATION_FLAGS(0x40 | 0x80000 | 0x4000))?;
        operation.DeleteItem(&item, None::<&IFileOperationProgressSink>)?;
        operation.PerformOperations()?;
        ensure!(!operation.GetAnyOperationsAborted()?.as_bool(), "Windows 回收操作已取消");
    }
    Ok(())
}
