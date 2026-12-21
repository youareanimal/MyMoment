use tauri::WebviewWindow;
use webview2_com::{
    CoTaskMemPWSTR, ContextMenuRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ContextMenuRequestedEventArgs, ICoreWebView2_11,
    },
};
use windows::core::{Interface, BOOL, PWSTR};

fn edit_command(name: &str) -> bool {
    matches!(
        name,
        "cut" | "copy" | "paste" | "selectAll" | "undo" | "redo"
    )
}

/// Preserve the engine's built-in text editing commands. The app gets
/// no clipboard access, IPC entry point, native menu callback or file path.
unsafe fn allow_edit_menu(
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
) -> windows::core::Result<bool> {
    let mut editable = BOOL::default();
    args.ContextMenuTarget()?.IsEditable(&mut editable)?;
    if !editable.as_bool() {
        return Ok(false);
    }
    let items = args.MenuItems()?;
    let mut count = 0;
    items.Count(&mut count)?;
    let mut allowed = 0;
    for index in (0..count).rev() {
        let item = items.GetValueAtIndex(index)?;
        let mut name = PWSTR::null();
        item.Name(&mut name)?;
        if edit_command(&CoTaskMemPWSTR::from(name).to_string()) {
            allowed += 1;
        } else {
            items.RemoveValueAtIndex(index)?;
        }
    }
    Ok(allowed != 0)
}

pub fn install(window: &WebviewWindow) {
    let result = window.with_webview(|view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let handler = ContextMenuRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                // Any probe/filter error fails closed, not into the raw browser menu.
                args.SetHandled(!allow_edit_menu(&args).unwrap_or(false))?;
            }
            Ok(())
        }));
        let mut token = 0;
        if core
            .cast::<ICoreWebView2_11>()
            .and_then(|core| core.add_ContextMenuRequested(&handler, &mut token))
            .is_err()
        {
            // Old runtimes still support keyboard editing, but must not show
            // navigation, developer, download, video or browser menu actions.
            if let Ok(settings) = core.Settings() {
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
            }
        }
    });
    if let Err(error) = result {
        eprintln!("无法配置 WebView2 右键菜单：{error}");
    }
}

#[cfg(test)]
mod tests {
    use super::edit_command;

    #[test]
    fn allowlist_is_editing_only() {
        for name in ["cut", "copy", "paste", "selectAll", "undo", "redo"] {
            assert!(edit_command(name), "{name}");
        }
        for name in [
            "back",
            "forward",
            "reload",
            "refresh",
            "saveAs",
            "saveVideoAs",
            "copyImage",
            "moreTools",
            "inspect",
            "extension",
            "spellCheck",
            "custom",
            "",
        ] {
            assert!(!edit_command(name), "{name}");
        }
    }
}
