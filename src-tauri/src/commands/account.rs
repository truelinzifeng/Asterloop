//! Local-only account bridge. Neither raw responses nor parser errors enter application logs.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::DialogExt;

#[derive(Default, Serialize, Deserialize)]
pub struct Tools {
    script: Option<PathBuf>,
    directory: Option<PathBuf>,
}

fn settings(app: &AppHandle) -> Result<PathBuf, &'static str> {
    Ok(app
        .path()
        .local_data_dir()
        .map_err(|_| "storage")?
        .join("Asterloop/accounts/tools.json"))
}

fn read_tools(app: &AppHandle) -> Result<Tools, &'static str> {
    let path = settings(app)?;
    if !path.exists() {
        return Ok(Tools::default());
    }
    serde_json::from_slice(&fs::read(path).map_err(|_| "storage")?).map_err(|_| "storage")
}

fn defaults(app: &AppHandle, mut tools: Tools) -> Result<Tools, &'static str> {
    if tools.script.is_none() {
        let portable = super::utils::get_exe_directory()
            .map_err(|_| "runtime")?
            .join("tools/capture/start.cmd");
        if script_ok(&portable) {
            tools.script = Some(portable);
        }
    }
    if tools.directory.is_none() {
        let out = app
            .path()
            .local_data_dir()
            .map_err(|_| "storage")?
            .join("Asterloop/capture");
        if !local(&out) || synced(&out) {
            return Err("directory");
        }
        fs::create_dir_all(&out).map_err(|_| "directory")?;
        tools.directory = Some(out);
    }
    Ok(tools)
}

fn local(path: &Path) -> bool {
    path.is_absolute()
        && !path.to_string_lossy().starts_with(r"\\")
        && !path.to_string_lossy().starts_with("//")
}

fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn script_ok(path: &Path) -> bool {
    local(path) && path.is_file() && matches!(extension(path).as_str(), "cmd" | "bat" | "exe")
}

fn synced(path: &Path) -> bool {
    path.ancestors().any(|p| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if p.symlink_metadata()
                .is_ok_and(|m| m.file_attributes() & 0x400 != 0)
            {
                return true;
            }
        }
        p.is_symlink() || p.join(".stfolder").exists() || p.join(".stignore").exists()
    })
}

// A WebView cannot supply a command, arguments, executable path or shell expression.
#[tauri::command]
pub async fn account_tools(
    window: Window,
    app: AppHandle,
    action: String,
) -> Result<Tools, &'static str> {
    if window.label() != "main" {
        return Err("window");
    }
    let mut tools = read_tools(&app)?;
    match action.as_str() {
        "read" => return defaults(&app, tools),
        "launch" => {
            let tools = defaults(&app, tools)?;
            let out = tools
                .directory
                .as_ref()
                .filter(|p| local(p) && p.is_dir() && !synced(p))
                .ok_or("directory")?;
            let path = tools
                .script
                .as_ref()
                .filter(|p| script_ok(p))
                .ok_or("script")?;
            let mut command = Command::new(path);
            let bundled = super::utils::get_exe_directory()
                .map_err(|_| "runtime")?
                .join("tools/capture/start.cmd");
            let cwd = if path == &bundled {
                out.as_path()
            } else {
                let dir = path.parent().ok_or("script")?;
                if synced(dir) || dir.starts_with(bundled.ancestors().nth(3).ok_or("script")?) {
                    return Err("directory");
                }
                dir
            };
            command.current_dir(cwd).env("ASTERLOOP_CAPTURE_DIR", out);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x00000010); // separate console for interactive .cmd tools
            }
            let mut child = command.spawn().map_err(|_| "script")?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(tools);
        }
        "script" => {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter("Windows", &["cmd", "bat", "exe"])
                .blocking_pick_file()
            else {
                return defaults(&app, tools);
            };
            let path = file.into_path().map_err(|_| "script")?;
            if !script_ok(&path) {
                return Err("script");
            }
            tools.script = Some(path);
        }
        "directory" => {
            let Some(folder) = app.dialog().file().blocking_pick_folder() else {
                return defaults(&app, tools);
            };
            let path = folder.into_path().map_err(|_| "directory")?;
            if !local(&path) || !path.is_dir() || synced(&path) {
                return Err("directory");
            }
            tools.directory = Some(path);
        }
        "clear" => tools = Tools::default(),
        _ => return Err("action"),
    }
    let file = settings(&app)?;
    fs::create_dir_all(file.parent().ok_or("storage")?).map_err(|_| "storage")?;
    fs::write(file, serde_json::to_vec(&tools).map_err(|_| "storage")?).map_err(|_| "storage")?;
    defaults(&app, tools)
}

fn capture(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    local(path)
        && (matches!(extension(path).as_str(), "json" | "txt" | "toplogin")
            || (name.starts_with("toplogin") && path.extension().is_none()))
        && !path.is_symlink()
        && path.is_file()
}

fn latest(app: &AppHandle) -> Result<PathBuf, &'static str> {
    let dir = defaults(app, read_tools(app)?)?
        .directory
        .ok_or("directory")?;
    if !local(&dir) || synced(&dir) {
        return Err("directory");
    }
    fs::read_dir(dir)
        .map_err(|_| "directory")?
        .flatten()
        .filter_map(|f| {
            let path = f.path();
            if !capture(&path) {
                return None;
            }
            Some((f.metadata().ok()?.modified().ok()?, path))
        })
        .max()
        .map(|(_, path)| path)
        .ok_or("empty")
}

#[tauri::command]
pub async fn account_library(
    window: Window,
    app: AppHandle,
    region: String,
    path: Option<PathBuf>,
    newest: bool,
) -> Result<Value, &'static str> {
    if window.label() != "main" || !matches!(region.as_str(), "CN" | "JP") {
        return Err("region");
    }
    tokio::task::spawn_blocking(move || {
        let path = if newest { Some(latest(&app)?) } else { path };
        if path.as_ref().is_some_and(|p| !capture(p)) {
            return Err("file");
        }
        let root = super::utils::get_exe_directory().map_err(|_| "runtime")?;
        let (python, args) =
            super::battle_editor::resolve_editor_python(&root).map_err(|_| "runtime")?;
        let mut command = Command::new(python);
        command
            .args(args)
            .arg("-B")
            .arg(root.join("agent/account_library.py"))
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().map_err(|_| "runtime")?;
        let request = json!({ "region": region, "path": path });
        child
            .stdin
            .take()
            .ok_or("runtime")?
            .write_all(request.to_string().as_bytes())
            .map_err(|_| "runtime")?;
        let output = child.wait_with_output().map_err(|_| "runtime")?;
        if output.status.code() == Some(2) {
            return Err("region");
        }
        if !output.status.success() {
            return Err("invalid");
        }
        serde_json::from_slice(&output.stdout).map_err(|_| "invalid")
    })
    .await
    .map_err(|_| "runtime")?
}
