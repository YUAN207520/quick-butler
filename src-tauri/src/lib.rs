use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WindowEvent};
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// GUI 子系统进程启动控制台程序（如 reg.exe）时会弹一下黑框，
/// 加上 CREATE_NO_WINDOW 可完全隐藏该窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 启动一个不显示控制台窗口的命令。
fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// 按钮目标的类别。前端按类别决定校验与启动方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    /// http(s) / mailto 等网页地址
    Url,
    /// 本地目录，用资源管理器打开
    Dir,
    /// 本地文件，用系统默认程序打开
    File,
    /// 可执行程序 / 带参数命令
    App,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    pub kind: TargetKind,
    /// 目标：URL、绝对路径或可执行文件路径
    pub target: String,
    /// 可选启动参数（仅 app 生效）
    #[serde(default)]
    pub args: Vec<String>,
    /// 可选工作目录（仅 app 生效）
    #[serde(default)]
    pub work_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchResult {
    pub ok: bool,
    pub message: String,
}

fn err(msg: impl Into<String>) -> LaunchResult {
    LaunchResult {
        ok: false,
        message: msg.into(),
    }
}

fn ok(msg: impl Into<String>) -> LaunchResult {
    LaunchResult {
        ok: true,
        message: msg.into(),
    }
}

const URL_SCHEMES: [&str; 5] = ["http://", "https://", "mailto:", "tel:", "ftp://"];

/// 启动参数上限：Windows 命令行总长约 32KB，超出会被 CreateProcess 直接拒绝。
/// 这里提前拦截并给出可读提示，同时避免把超大 Vec 克隆进阻塞线程池。
const MAX_ARGS: usize = 64;
const MAX_ARG_LEN: usize = 4096;
const MAX_WORK_DIR_LEN: usize = 1024;

fn validate_launch_args(req: &LaunchRequest) -> Option<String> {
    if req.args.len() > MAX_ARGS {
        return Some(format!("启动参数过多（最多 {MAX_ARGS} 个）"));
    }
    if req.args.iter().any(|a| a.len() > MAX_ARG_LEN) {
        return Some(format!("单个启动参数过长（最多 {MAX_ARG_LEN} 字符）"));
    }
    if req.work_dir.as_ref().is_some_and(|d| d.len() > MAX_WORK_DIR_LEN) {
        return Some(format!("工作目录路径过长（最多 {MAX_WORK_DIR_LEN} 字符）"));
    }
    None
}

fn is_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    URL_SCHEMES.iter().any(|p| lower.starts_with(p))
}

/// 检查路径是否存在，返回原始输入以便报错时提示。
fn require_existing(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("目标为空".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.exists() {
        return Err(format!("路径不存在：{}", trimmed));
    }
    Ok(path)
}

/// 把 `~`、`%USERPROFILE%` 之类的常见占位符展开为真实路径。
fn expand(raw: &str) -> String {
    let mut out = raw.trim().to_string();
    if out.starts_with("~/") || out.starts_with("~\\") {
        if let Ok(home) = std::env::var("USERPROFILE") {
            out = format!("{}{}", home, &out[1..]);
        }
    }
    if out.contains('%') {
        let mut expanded = String::with_capacity(out.len());
        let mut rest = out.as_str();
        while let Some(start) = rest.find('%') {
            match rest[start + 1..].find('%') {
                Some(end_rel) => {
                    let var = &rest[start + 1..start + 1 + end_rel];
                    expanded.push_str(&rest[..start]);
                    // 空变量名（连续 %%）或变量不存在时保留原始文本，避免路径被静默清空
                    if var.is_empty() {
                        expanded.push_str("%%");
                    } else {
                        match std::env::var(var) {
                            Ok(v) => expanded.push_str(&v),
                            Err(_) => {
                                expanded.push('%');
                                expanded.push_str(var);
                                expanded.push('%');
                            }
                        }
                    }
                    rest = &rest[start + 1 + end_rel + 1..];
                }
                None => {
                    // 无闭合的 %：保留原文（含 % 之后的全部内容），不做替换
                    expanded.push_str(rest);
                    rest = "";
                    break;
                }
            }
        }
        expanded.push_str(rest);
        out = expanded;
    }
    out
}

/// 用资源管理器打开目录。
fn reveal_dir(path: &Path) -> LaunchResult {
    let mut cmd = Command::new("explorer");
    // 同 open_app_folder：explorer 需要原始命令行，否则含空格的路径会被转义坏掉
    #[cfg(windows)]
    cmd.raw_arg(format!("\"{}\"", path.display()));
    #[cfg(not(windows))]
    cmd.arg(path);
    match cmd.spawn() {
        // explorer.exe 常以非零码退出，这里只关心能否启动
        Ok(_) => ok(format!("已打开目录 {}", path.display())),
        Err(e) => err(format!("打开目录失败：{e}")),
    }
}

/// 用系统默认关联程序打开文件。走 opener 插件，避免 cmd start 的控制台闪烁与转义问题。
fn open_file(app: &AppHandle<impl Runtime>, path: &Path) -> LaunchResult {
    match app
        .opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
    {
        Ok(_) => ok(format!("已打开 {}", path.display())),
        Err(e) => err(format!("打开文件失败：{e}")),
    }
}

/// 启动目标。异步执行：路径检查与进程创建在慢盘上可能阻塞。
#[tauri::command]
async fn open_target<R: Runtime>(app: AppHandle<R>, req: LaunchRequest) -> LaunchResult {
    if let Some(msg) = validate_launch_args(&req) {
        return err(msg);
    }
    // URL 不做 %VAR% 展开（百分号编码可能被误当成变量），其余类型统一展开占位符
    let target = if req.kind == TargetKind::Url {
        req.target.trim().to_string()
    } else {
        expand(&req.target)
    };
    if target.is_empty() {
        return err("目标为空");
    }

    match req.kind {
        TargetKind::Url => {
            if !is_url(&target) {
                return err("仅支持 http(s)、mailto、tel、ftp 链接");
            }
            match app.opener().open_url(&target, None::<&str>) {
                Ok(_) => ok(format!("已打开 {}", target)),
                Err(e) => err(format!("打开网页失败：{e}")),
            }
        }
        TargetKind::Dir => match require_existing(&target) {
            Ok(path) if path.is_dir() => reveal_dir(&path),
            Ok(_) => err(format!("不是目录：{target}")),
            Err(e) => err(e),
        },
        TargetKind::File => match require_existing(&target) {
            Ok(path) if path.is_dir() => reveal_dir(&path), // 目录误标为文件时自动降级
            Ok(path) => open_file(&app, &path),
            Err(e) => err(e),
        },
        TargetKind::App => {
            let path = match require_existing(&target) {
                Ok(p) => p,
                Err(e) => return err(e),
            };
            // 只有可执行文件能直接 spawn；.msc/.bat/.lnk/.cpl 等交给系统默认关联程序
            let ext = path
                .extension()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if ext != "exe" && ext != "com" {
                return open_file(&app, &path);
            }
            // 进程创建与工作目录检查放到阻塞线程池，避免网络盘上阻塞异步执行器
            let args = req.args.clone();
            let work_dir = req.work_dir.clone();
            let spawn_path = path.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                let mut cmd = Command::new(&spawn_path);
                if !args.is_empty() {
                    cmd.args(&args);
                }
                if let Some(dir) = work_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let wd = Path::new(dir);
                    if wd.is_dir() {
                        cmd.current_dir(wd);
                    }
                }
                cmd.spawn()
            })
            .await;
            match result {
                Ok(Ok(child)) => ok(format!("已启动 {} (PID {})", path.display(), child.id())),
                Ok(Err(e)) => err(format!("启动应用失败：{e}")),
                Err(e) => err(format!("启动任务异常：{e}")),
            }
        }
    }
}

/// 校验目标是否可访问，供编辑器实时提示，不实际启动。
/// 异步执行：路径存在性检查在网络盘上可能阻塞，避免卡住 UI。
#[tauri::command]
async fn probe_target(req: LaunchRequest) -> LaunchResult {
    if let Some(msg) = validate_launch_args(&req) {
        return err(msg);
    }
    // 与 open_target 保持一致：URL 不展开占位符，路径类先展开 ~、%VAR%
    let target = if req.kind == TargetKind::Url {
        req.target.trim().to_string()
    } else {
        expand(&req.target)
    };
    match req.kind {
        TargetKind::Url => {
            if is_url(&target) {
                ok("链接格式有效")
            } else {
                err("需要以 http:// 或 https:// 等开头")
            }
        }
        TargetKind::Dir | TargetKind::File | TargetKind::App => {
            // 存在性检查可能命中网络盘，放到阻塞线程池避免拖慢异步执行器
            let kind = req.kind;
            let result = tauri::async_runtime::spawn_blocking(move || match kind {
                TargetKind::Dir => match require_existing(&target) {
                    Ok(p) if p.is_dir() => ok("目录存在"),
                    Ok(_) => err("该路径不是目录"),
                    Err(e) => err(e),
                },
                TargetKind::File => match require_existing(&target) {
                    Ok(p) if p.is_file() => ok("文件存在"),
                    // 与 open_target 对齐：目录会被自动降级为「打开目录」，不算错误
                    Ok(p) if p.is_dir() => ok("该路径是目录，运行时会以资源管理器打开"),
                    Ok(_) => err("该路径既不是文件也不是目录"),
                    Err(e) => err(e),
                },
                TargetKind::App => match require_existing(&target) {
                    Ok(p) if p.is_file() => ok("程序存在"),
                    Ok(_) => err("该路径不是文件"),
                    Err(e) => err(e),
                },
                TargetKind::Url => unreachable!(),
            })
            .await;
            match result {
                Ok(res) => res,
                Err(e) => err(format!("校验任务异常：{e}")),
            }
        }
    }
}

/// 配置目录（不存在时创建）。配置与窗口状态都落在同一目录下。
fn app_data_dir(app: &AppHandle<impl Runtime>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法定位配置目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建配置目录：{e}"))?;
    Ok(dir)
}

fn config_file(app: &AppHandle<impl Runtime>) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("shortcuts.json"))
}

/// 读取配置原文。返回 None 表示首次运行。
/// 异步执行：磁盘（尤其被安全软件扫描时）可能较慢，避免阻塞主线程。
#[tauri::command]
async fn load_config<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    let path = config_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !path.exists() {
            return Ok(None);
        }
        fs::read_to_string(&path)
            .map(Some)
            .map_err(|e| format!("读取配置失败：{e}"))
    })
    .await
    .map_err(|e| format!("读取任务异常：{e}"))?
}

/// 原子写入配置：先写临时文件再替换，避免写到一半损坏。
#[tauri::command]
async fn save_config<R: Runtime>(app: AppHandle<R>, content: String) -> Result<(), String> {
    let path = config_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let tmp = path.with_extension("json.tmp");
        // 写入失败时删除半成品临时文件，避免不断累积垃圾
        let write = (|| -> Result<(), String> {
            let mut f = fs::File::create(&tmp).map_err(|e| format!("创建临时文件失败：{e}"))?;
            f.write_all(content.as_bytes())
                .map_err(|e| format!("写入配置失败：{e}"))?;
            // 落盘失败说明数据可能未真正写入，继续 rename 会得到损坏的配置
            f.sync_all().map_err(|e| format!("同步配置到磁盘失败：{e}"))
        })();
        if let Err(e) = write {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
        fs::rename(&tmp, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("替换配置文件失败：{e}")
        })
    })
    .await
    .map_err(|e| format!("保存任务异常：{e}"))?
}

/// 校验导入/导出路径：仅允许 JSON 文件，拒绝明显敏感的系统目录。
/// 这两个命令只服务于配置导入导出，不应成为任意文件读写的通用通道。
fn validated_config_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("路径为空".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("需要使用绝对路径".to_string());
    }
    let ext = path
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "json" {
        return Err("仅允许 JSON 配置文件".to_string());
    }

    const DENIED: [&str; 4] = [
        "\\windows\\system32",
        "\\windows\\syswow64",
        "\\windows\\winsxs",
        "\\$recycle.bin",
    ];
    fn is_denied(p: &Path) -> bool {
        // canonicalize 结果可能带 \\?\ 前缀，统一转小写后做子串匹配即可
        let lower = p.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
        DENIED.iter().any(|d| lower.contains(d))
    }
    // 先按字面路径拦截一次，省掉明显的非法请求
    if is_denied(&path) {
        return Err("不允许写入系统目录".to_string());
    }
    // 再解析真实路径：junction / 符号链接 / 8.3 短名（如 SYSTEM~1）
    // 都能被 canonicalize 展开成最终长路径，防止通过别名绕过黑名单。
    if let Ok(real) = fs::canonicalize(&path) {
        if is_denied(&real) {
            return Err("不允许写入系统目录".to_string());
        }
        return Ok(real);
    }
    // 目标文件尚不存在（导出场景）：校验父目录的真实路径
    let real_parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "路径无效".to_string())?;
    match fs::canonicalize(real_parent) {
        Ok(real_parent) => {
            if is_denied(&real_parent) {
                return Err("不允许写入系统目录".to_string());
            }
            let name = path.file_name().ok_or_else(|| "路径无效".to_string())?;
            Ok(real_parent.join(name))
        }
        // 父目录不存在/无法解析：写入本来也会失败，直接拒绝，
        // 避免尾随点空格等别名绕过黑名单
        Err(_) => Err("目标目录不存在或不可访问".to_string()),
    }
}

/// 把配置文本写到任意路径（导出用）。
#[tauri::command]
async fn write_text_to(path: String, content: String) -> Result<(), String> {
    let target = validated_config_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        fs::write(&target, content.as_bytes()).map_err(|e| format!("写入文件失败：{e}"))
    })
    .await
    .map_err(|e| format!("写入任务异常：{e}"))?
}

/// 从任意路径读取配置文本（导入用）。
#[tauri::command]
async fn read_text_from(path: String) -> Result<String, String> {
    let target = validated_config_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        fs::read_to_string(&target).map_err(|e| format!("读取文件失败：{e}"))
    })
    .await
    .map_err(|e| format!("读取任务异常：{e}"))?
}

const AUTOSTART_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_NAME: &str = "QuickButler";

/// 查询是否已设置为开机自启动（HKCU Run 项是否存在）。
#[tauri::command]
async fn get_autostart() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let output = hidden_command("reg")
            .args(["query", AUTOSTART_KEY, "/v", AUTOSTART_NAME])
            .output()
            .map_err(|e| format!("查询注册表失败：{e}"))?;
        Ok(output.status.success())
    })
    .await
    .map_err(|e| format!("查询任务异常：{e}"))?
}

/// 设置或取消开机自启动。开启时写入当前可执行文件路径。
#[tauri::command]
async fn set_autostart(enabled: bool) -> Result<LaunchResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if enabled {
            let exe = std::env::current_exe().map_err(|e| format!("无法定位程序路径：{e}"))?;
            let output = hidden_command("reg")
                .args([
                    "add",
                    AUTOSTART_KEY,
                    "/v",
                    AUTOSTART_NAME,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &format!("\"{}\"", exe.display()),
                    "/f",
                ])
                .output()
                .map_err(|e| format!("写入注册表失败：{e}"))?;
            if output.status.success() {
                Ok(ok("已开启开机自启动"))
            } else {
                Err(String::from_utf8_lossy(&output.stderr).to_string())
            }
        } else {
            let output = hidden_command("reg")
                .args(["delete", AUTOSTART_KEY, "/v", AUTOSTART_NAME, "/f"])
                .output()
                .map_err(|e| format!("删除注册表项失败：{e}"))?;
            if output.status.success() {
                Ok(ok("已关闭开机自启动"))
            } else {
                Err(String::from_utf8_lossy(&output.stderr).to_string())
            }
        }
    })
    .await
    .map_err(|e| format!("设置任务异常：{e}"))?
}

/// 在资源管理器中定位并选中当前程序所在的文件夹。
#[tauri::command]
async fn open_app_folder() -> LaunchResult {
    match tauri::async_runtime::spawn_blocking(|| {
        let exe = std::env::current_exe()?;
        let mut cmd = Command::new("explorer");
        // explorer.exe 不按 CommandLineToArgvW 规则解析引号，
        // Rust 的 .arg() 会额外转义导致 /select 开关失效，必须传原始命令行
        #[cfg(windows)]
        cmd.raw_arg(format!("/select,\"{}\"", exe.display()));
        #[cfg(not(windows))]
        cmd.arg(format!("/select,\"{}\"", exe.display()));
        cmd.spawn()
    })
    .await
    {
        Ok(Ok(_)) => ok("已打开程序所在文件夹"),
        Ok(Err(e)) => err(format!("打开文件夹失败：{e}")),
        Err(e) => err(format!("打开任务异常：{e}")),
    }
}

/// 首帧渲染完成后由前端调用，显示主窗口，避免启动时看到空白或闪烁。
#[tauri::command]
fn show_main_window<R: Runtime>(app: AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// 最近一次「非最大化」时的窗口几何，仅存在内存中：
/// 关闭时若窗口已最大化，用它作为下次还原的目标尺寸。
static RESTORE_GEOMETRY: Mutex<Option<WindowState>> = Mutex::new(None);

/// 保存的窗口几何信息（物理像素）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

fn window_state_file(app: &AppHandle<impl Runtime>) -> Option<PathBuf> {
    Some(app_data_dir(app).ok()?.join("window-state.json"))
}

fn load_window_state(app: &AppHandle<impl Runtime>) -> Option<WindowState> {
    let path = window_state_file(app)?;
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn persist_window_state(app: &AppHandle<impl Runtime>, state: WindowState) {
    let Some(path) = window_state_file(app) else { return };
    if let Ok(raw) = serde_json::to_vec(&state) {
        let _ = fs::write(path, raw);
    }
}

/// 采集当前窗口几何信息。
fn capture_window_state(win: &tauri::WebviewWindow<impl Runtime>) -> Option<WindowState> {
    let size = win.inner_size().ok()?;
    let pos = win.outer_position().ok()?;
    Some(WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: win.is_maximized().unwrap_or(false),
    })
}

pub fn run() {
    tauri::Builder::default()
        // 单实例必须最先注册：第二个进程启动时会把已有窗口带到前台后立刻退出，
        // 避免多个进程同时写 shortcuts.json 互相覆盖。
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 恢复上次的窗口尺寸/位置；若上次坐标已不在任何显示器内（如拔掉副屏），
            // 则跳过位置恢复，让窗口按配置居中，避免跑到屏幕外。
            if let Some(state) = load_window_state(&app.handle()) {
                if let Some(win) = app.get_webview_window("main") {
                    let width = state.width.clamp(320, 10000) as i32;
                    let height = state.height.clamp(240, 10000) as i32;
                    // 只要窗口与任一显示器有足够的可见交集，就认为坐标有效
                    let on_screen = app
                        .available_monitors()
                        .map(|monitors| {
                            if monitors.is_empty() {
                                return true;
                            }
                            monitors.iter().any(|m| {
                                let mp = m.position();
                                let ms = m.size();
                                let overlap_w = (state.x + width).min(mp.x + ms.width as i32)
                                    - state.x.max(mp.x);
                                let overlap_h = (state.y + height).min(mp.y + ms.height as i32)
                                    - state.y.max(mp.y);
                                overlap_w >= 80 && overlap_h >= 40
                            })
                        })
                        .unwrap_or(true);
                    if on_screen {
                        let _ = win.set_size(PhysicalSize::new(width as u32, height as u32));
                        let _ = win.set_position(PhysicalPosition::new(state.x, state.y));
                    }
                    if state.maximized {
                        let _ = win.maximize();
                    }
                    // 非最大化几何同步进内存缓存，避免启动后未拖动就直接关闭时丢失还原尺寸
                    if !state.maximized {
                        if let Ok(mut guard) = RESTORE_GEOMETRY.lock() {
                            *guard = Some(state);
                        }
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                // 拖动/缩放只更新内存缓存，不写盘
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if let Some(win) = window.app_handle().get_webview_window(window.label()) {
                        if let Some(state) = capture_window_state(&win) {
                            if !state.maximized {
                                if let Ok(mut guard) = RESTORE_GEOMETRY.lock() {
                                    *guard = Some(state);
                                }
                            }
                        }
                    }
                }
                // 仅在关闭时写盘一次
                WindowEvent::CloseRequested { .. } => {
                    let app = window.app_handle().clone();
                    if let Some(win) = app.get_webview_window(window.label()) {
                        if let Some(mut state) = capture_window_state(&win) {
                            if state.maximized {
                                if let Ok(guard) = RESTORE_GEOMETRY.lock() {
                                    if let Some(restore) = *guard {
                                        state = WindowState {
                                            maximized: true,
                                            ..restore
                                        };
                                    }
                                }
                            }
                            persist_window_state(&app, state);
                        }
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_target,
            probe_target,
            load_config,
            save_config,
            write_text_to,
            read_text_from,
            get_autostart,
            set_autostart,
            open_app_folder,
            show_main_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // 进程退出前确保窗口几何落盘（与 CloseRequested 互为双保险）
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                if let Some(win) = app.get_webview_window("main") {
                    if let Some(mut state) = capture_window_state(&win) {
                        if state.maximized {
                            if let Ok(guard) = RESTORE_GEOMETRY.lock() {
                                if let Some(restore) = *guard {
                                    state = WindowState {
                                        maximized: true,
                                        ..restore
                                    };
                                }
                            }
                        }
                        persist_window_state(&app, state);
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_userprofile_placeholder() {
        let home = std::env::var("USERPROFILE").expect("USERPROFILE 应存在");
        assert_eq!(expand("%USERPROFILE%\\Desktop"), format!("{home}\\Desktop"));
    }

    #[test]
    fn expands_tilde_form() {
        let home = std::env::var("USERPROFILE").unwrap();
        assert_eq!(expand("~/Docs"), format!("{home}/Docs"));
    }

    #[test]
    fn keeps_plain_paths_untouched() {
        assert_eq!(expand(" D:\\Projects "), "D:\\Projects");
    }

    #[test]
    fn unknown_variable_is_kept_as_text() {
        // 不存在的变量保留原文，避免路径中段被静默清空
        assert_eq!(expand("%NOT_A_REAL_VAR_X%\\x"), "%NOT_A_REAL_VAR_X%\\x");
    }

    #[test]
    fn url_scheme_whitelist() {
        assert!(is_url("https://example.com"));
        assert!(is_url("HTTP://EXAMPLE.COM"));
        assert!(is_url("mailto:a@b.com"));
        assert!(is_url("tel:12345"));
        assert!(is_url("ftp://host"));
        assert!(!is_url("javascript:alert(1)"));
        assert!(!is_url("file:///C:/Windows"));
        assert!(!is_url("C:\\Windows\\notepad.exe"));
        assert!(!is_url(""));
    }

    #[test]
    fn rejects_missing_path() {
        let result = require_existing("Z:\\definitely\\not\\here.txt");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("路径不存在"));
    }

    #[test]
    fn rejects_empty_target() {
        assert!(require_existing("   ").is_err());
    }

    #[test]
    fn accepts_existing_system_file() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let notepad = format!("{windir}\\System32\\notepad.exe");
        let resolved = require_existing(&notepad).expect("notepad.exe 应该存在");
        assert!(resolved.is_file());
    }

    #[test]
    fn probe_rejects_bad_url_scheme() {
        let res = tauri::async_runtime::block_on(probe_target(LaunchRequest {
            kind: TargetKind::Url,
            target: "javascript:alert(1)".into(),
            args: vec![],
            work_dir: None,
        }));
        assert!(!res.ok);
    }

    #[test]
    fn probe_accepts_valid_url_scheme() {
        let res = tauri::async_runtime::block_on(probe_target(LaunchRequest {
            kind: TargetKind::Url,
            target: "https://example.com".into(),
            args: vec![],
            work_dir: None,
        }));
        assert!(res.ok);
    }

    #[test]
    fn probe_dir_and_file_mismatch_is_reported() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        // 目录当成文件校验：与 open_target 的自动降级对齐，视为可用
        let dir_as_file = tauri::async_runtime::block_on(probe_target(LaunchRequest {
            kind: TargetKind::File,
            target: windir.clone(),
            args: vec![],
            work_dir: None,
        }));
        assert!(dir_as_file.ok);

        // 把文件当目录校验：仍然是错误
        let file_as_dir = tauri::async_runtime::block_on(probe_target(LaunchRequest {
            kind: TargetKind::Dir,
            target: format!("{windir}\\System32\\notepad.exe"),
            args: vec![],
            work_dir: None,
        }));
        assert!(!file_as_dir.ok);
    }

    #[test]
    fn expand_keeps_unclosed_percent_text() {
        // 未闭合的 % 不应吞掉后面的内容
        assert_eq!(expand("%USERPROFILE"), "%USERPROFILE");
        assert_eq!(expand("C:\\a%b"), "C:\\a%b");
    }

    #[test]
    fn expand_keeps_unknown_variable_text() {
        // 不存在的变量保留原文，避免路径中段被静默清空
        assert_eq!(expand("%THIS_VAR_SHOULD_NOT_EXIST_12345%\\x"), "%THIS_VAR_SHOULD_NOT_EXIST_12345%\\x");
    }

    #[test]
    fn url_target_does_not_expand_percent() {
        // URL 里的百分号编码不能被当作环境变量展开
        let res = tauri::async_runtime::block_on(probe_target(LaunchRequest {
            kind: TargetKind::Url,
            target: "https://example.com/a%20b".into(),
            args: vec![],
            work_dir: None,
        }));
        assert!(res.ok);
    }

    #[test]
    fn non_exe_app_extension_detection() {
        // 记录扩展名判定逻辑：只有 exe/com 直接 spawn
        for name in ["a.exe", "a.com"] {
            let ext = std::path::Path::new(name)
                .extension()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            assert!(ext == "exe" || ext == "com", "{name} 应直接启动");
        }
        for name in ["a.msc", "a.bat", "a.lnk", "a.cpl"] {
            let ext = std::path::Path::new(name)
                .extension()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            assert!(ext != "exe" && ext != "com", "{name} 应交由系统关联程序");
        }
    }

    #[test]
    fn validated_path_accepts_json() {
        let tmp = std::env::temp_dir();
        let backup = tmp.join("quick-butler-test").join("quick-butler.json");
        let _ = fs::create_dir_all(backup.parent().unwrap());
        assert!(validated_config_path(&backup.display().to_string()).is_ok());
        // 大小写扩展名同样接受
        let upper = tmp.join("quick-butler-test").join("配置.JSON");
        assert!(validated_config_path(&upper.display().to_string()).is_ok());
    }

    #[test]
    fn expand_empty_variable_is_preserved() {
        // 连续的 %% 不是合法变量引用，应原样保留而不是被吃掉
        assert_eq!(expand("C:\\a%%b"), "C:\\a%%b");
        assert_eq!(expand("%%\\x"), "%%\\x");
    }

    #[test]
    fn validated_path_rejects_non_json_and_relative() {
        assert!(validated_config_path("D:\\x\\config.exe").is_err());
        assert!(validated_config_path("D:\\x\\config").is_err());
        assert!(validated_config_path("relative\\config.json").is_err());
        assert!(validated_config_path("   ").is_err());
    }

    #[test]
    fn validated_path_rejects_system_dirs() {
        assert!(validated_config_path("C:\\Windows\\System32\\evil.json").is_err());
        assert!(validated_config_path("C:/Windows/System32/evil.json").is_err());
        assert!(validated_config_path("C:\\Windows\\SysWOW64\\x.json").is_err());
    }

    #[test]
    fn validated_path_rejects_traversal_into_system_dirs() {
        // `..` 未在字面路径上展开时，靠 canonicalize 解析父目录兜底
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let traversal = format!("{windir}\\..\\Windows\\System32\\evil.json");
        assert!(validated_config_path(&traversal).is_err());
    }

#[test]
    fn validated_path_rejects_missing_parent_dir() {
        // 父目录不存在时直接拒绝，避免靠别名/尾随点绕过黑名单
        assert!(validated_config_path("Z:\\no\\such\\dir\\a.json").is_err());
    }

    #[test]
    fn launch_args_limits_are_enforced() {
        let base = LaunchRequest {
            kind: TargetKind::App,
            target: "a.exe".into(),
            args: vec![],
            work_dir: None,
        };
        assert!(validate_launch_args(&base).is_none());

        let too_many = LaunchRequest {
            args: vec!["x".into(); MAX_ARGS + 1],
            ..base.clone()
        };
        assert!(validate_launch_args(&too_many).is_some());

        let too_long = LaunchRequest {
            args: vec!["x".repeat(MAX_ARG_LEN + 1)],
            ..base.clone()
        };
        assert!(validate_launch_args(&too_long).is_some());

        let work_dir_long = LaunchRequest {
            work_dir: Some("x".repeat(MAX_WORK_DIR_LEN + 1)),
            ..base
        };
        assert!(validate_launch_args(&work_dir_long).is_some());
    }
}