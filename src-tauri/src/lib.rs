use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind as LogTargetKind, TimezoneStrategy};
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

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

/// 允许打开的 URL scheme。与前端提示、opener 插件的默认权限保持一致；
/// ftp 未列入：现代 Windows 多无关联程序，且 opener 默认 scope 也不含它。
const URL_SCHEMES: [&str; 4] = ["http", "https", "mailto", "tel"];

/// 启动参数上限：Windows 命令行总长约 32KB，超出会被 CreateProcess 直接拒绝。
/// 这里提前拦截并给出可读提示，同时避免把超大 Vec 克隆进阻塞线程池。
const MAX_ARGS: usize = 64;
const MAX_ARG_LEN: usize = 4096;
const MAX_WORK_DIR_LEN: usize = 1024;
/// 与前端 `MAX_TARGET_LEN` 对齐。导入的配置可能绕过界面校验，
/// 启动入口再挡一次，避免超长串进入 CreateProcess / ShellExecute。
const MAX_TARGET_LEN: usize = 2048;

/// 配置文件内容上限。正常配置（数十个按钮）远小于此值；
/// 设上限是为了避免异常或恶意 payload 让阻塞线程池分配超大缓冲区。
/// 4MB 足以容纳上万按钮，不会误伤正常使用。
const MAX_CONFIG_BYTES: usize = 4 * 1024 * 1024;

/// 校验待写入的配置内容大小，返回可读错误信息。
fn validate_content_size(content: &str) -> Option<String> {
    if content.len() > MAX_CONFIG_BYTES {
        return Some(format!(
            "内容过大：{} 字节，上限 {} 字节",
            content.len(),
            MAX_CONFIG_BYTES
        ));
    }
    None
}

/// 读取文本文件，并强制 MAX_CONFIG_BYTES 上限。
///
/// 不能「先 metadata 再 read_to_string」：两步之间文件可被写大（TOCTOU），
/// 超大文件仍会整个读进内存。改为最多只读 MAX_CONFIG_BYTES + 1 字节，
/// 多出来的那一个字节用于判断是否超限。
fn read_capped_text(path: &Path) -> Result<String, String> {
    let file = fs::File::open(path).map_err(|e| format!("读取文件失败：{e}"))?;
    let mut buf = Vec::new();
    // take 限制读取字节数，避免超大文件把内存吃满
    file.take(MAX_CONFIG_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取文件失败：{e}"))?;
    if buf.len() > MAX_CONFIG_BYTES {
        return Err(format!("配置文件过大：超过 {MAX_CONFIG_BYTES} 字节上限"));
    }
    String::from_utf8(buf).map_err(|_| "配置文件不是合法的 UTF-8 文本".to_string())
}

fn validate_launch_args(req: &LaunchRequest) -> Option<String> {
    if req.target.len() > MAX_TARGET_LEN {
        return Some(format!("目标过长（最多 {MAX_TARGET_LEN} 字节）"));
    }
    if req.args.len() > MAX_ARGS {
        return Some(format!("启动参数过多（最多 {MAX_ARGS} 个）"));
    }
    if req.args.iter().any(|a| a.len() > MAX_ARG_LEN) {
        return Some(format!("单个启动参数过长（最多 {MAX_ARG_LEN} 字节）"));
    }
    if req
        .work_dir
        .as_ref()
        .is_some_and(|d| d.len() > MAX_WORK_DIR_LEN)
    {
        return Some(format!("工作目录路径过长（最多 {MAX_WORK_DIR_LEN} 字节）"));
    }
    None
}

fn is_url(raw: &str) -> bool {
    // 用 url crate 严格解析：手写 starts_with 前缀匹配会把
    // "https://" 之类残缺串、控制字符或 "http://a\nb" 放进 ShellExecute。
    // http(s) 必须能解析出主机名；mailto/tel 用 opaque 形式（无 host）同样合法。
    let trimmed = raw.trim();
    // url crate 按 WHATWG 规范会静默剥掉 URL 中的换行/制表符，
    // 含控制字符的输入先在这里直接拒绝（避免日志注入与后续拼接歧义）
    if trimmed.chars().any(|c| c.is_control()) {
        return false;
    }
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return false;
    };
    let scheme = parsed.scheme();
    if !URL_SCHEMES.contains(&scheme) {
        return false;
    }
    match scheme {
        "http" | "https" => parsed.host_str().is_some(),
        _ => true,
    }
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

/// 与 `require_existing` 相同，但同时判定目标是否目录。
///
/// 目录判定（`is_dir`）也是一次 stat 调用，在断连的网络盘上同样会阻塞数十秒。
/// 必须和存在性检查在同一段阻塞任务里完成，否则又回到异步执行器线程上做 stat。
fn require_existing_kind(raw: &str) -> Result<(PathBuf, bool), String> {
    let path = require_existing(raw)?;
    let is_dir = path.is_dir();
    Ok((path, is_dir))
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

/// 统一启动 explorer：Windows 下必须传原始命令行，
/// 因为 explorer.exe 不按 CommandLineToArgvW 规则解析参数，
/// Rust 的 `.arg()` 会额外转义引号，导致 `/select` 开关被忽略。
///
/// `select` 为 true 时在文件夹中选中 `path`，否则直接打开该目录。
fn open_explorer(path: &Path, select: bool) -> std::io::Result<std::process::Child> {
    let mut cmd = Command::new("explorer");
    let spec = if select {
        format!("/select,\"{}\"", path.display())
    } else {
        format!("\"{}\"", path.display())
    };
    #[cfg(windows)]
    cmd.raw_arg(spec);
    #[cfg(not(windows))]
    cmd.arg(spec);
    cmd.spawn()
}

/// 用资源管理器打开目录。
fn reveal_dir(path: &Path) -> LaunchResult {
    match open_explorer(path, false) {
        // explorer.exe 常以非零码退出，这里只关心能否启动
        Ok(_) => ok(format!("已打开目录 {}", path.display())),
        Err(e) => err(format!("打开目录失败：{e}")),
    }
}

/// 是否可直接 spawn 的可执行文件。
/// .msc/.bat/.lnk/.cpl 等没有进程映像，交给系统默认关联程序处理。
fn is_directly_executable(path: &Path) -> bool {
    matches!(
        path.extension()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .as_deref(),
        Some("exe") | Some("com")
    )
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
                return err("仅支持 http(s)、mailto、tel 链接");
            }
            match app.opener().open_url(&target, None::<&str>) {
                Ok(_) => ok(format!("已打开 {}", target)),
                Err(e) => err(format!("打开网页失败：{e}")),
            }
        }
        TargetKind::Dir => {
            // 存在性与目录判断放到阻塞线程池：网络盘/断开的挂载点上
            // path.exists() 可能阻塞数十秒，会冻结同一个异步 worker
            let t = target.clone();
            match tauri::async_runtime::spawn_blocking(move || require_existing_kind(&t)).await {
                Ok(Ok((path, true))) => reveal_dir(&path),
                Ok(Ok((_, false))) => err(format!("不是目录：{target}")),
                Ok(Err(e)) => err(e),
                Err(e) => err(format!("检查路径失败：{e}")),
            }
        }
        TargetKind::File => {
            // 目录误标为文件时自动降级为打开所在目录
            let t = target.clone();
            match tauri::async_runtime::spawn_blocking(move || require_existing_kind(&t)).await {
                Ok(Ok((path, true))) => reveal_dir(&path),
                Ok(Ok((path, false))) => open_file(&app, &path),
                Ok(Err(e)) => err(e),
                Err(e) => err(format!("检查路径失败：{e}")),
            }
        }
        TargetKind::App => {
            // 存在性检查同样下沉到阻塞线程池
            let t = target.clone();
            let path =
                match tauri::async_runtime::spawn_blocking(move || require_existing(&t)).await {
                    Ok(Ok(p)) => p,
                    Ok(Err(e)) => return err(e),
                    Err(e) => return err(format!("检查路径失败：{e}")),
                };
            // 只有可执行文件能直接 spawn；其余交给系统默认关联程序
            if !is_directly_executable(&path) {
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
                    // 与 target 保持一致：工作目录同样支持 ~、%VAR% 占位符；
                    // 展开后再判断是否存在，否则 %USERPROFILE% 这类写法会被静默忽略
                    let expanded = expand(dir);
                    let wd = Path::new(&expanded);
                    if !wd.is_dir() {
                        // 静默忽略会让人以为工作目录已生效，启动后再排查很难定位
                        return Err(format!("工作目录不存在或不是目录：{expanded}"));
                    }
                    cmd.current_dir(wd);
                }
                cmd.spawn().map_err(|e| e.to_string())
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
            // 存在性检查可能命中网络盘或断开的挂载点，阻塞时间不可控。
            // 放进单个阻塞任务，任务内部自己做超时判断：
            //   · 探测本身跑在独立线程，主流程只等最多 5 秒
            //   · 超时后探测线程仍在跑（进程内无法强制中断阻塞 IO），
            //     但它只占 1 个线程，且结束后自行退出，不会污染线程池
            let kind = req.kind;
            tauri::async_runtime::spawn_blocking(move || {
                // 同时在跑的探测线程上限。断开的网络盘会让探测线程永久阻塞，
                // 用户反复点「校验」时线程会一直累积；到上限就拒绝新探测，
                // 超时返回本身就是给用户的提示。
                const MAX_PROBE_THREADS: usize = 4;
                static PROBING: AtomicUsize = AtomicUsize::new(0);

                const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
                // 原子地「检查并占用」一个配额：先 load 再 fetch_add 的写法
                // 在并发调用时会同时通过检查、把上限穿透（TOCTOU）。
                // 用 compare_exchange 循环重试直到占到或确认已满；不依赖
                // fetch_update/try_update（不同 Rust 版本命名不同，MSRV 为 1.77）。
                let mut cur = PROBING.load(Ordering::Acquire);
                loop {
                    if cur >= MAX_PROBE_THREADS {
                        return err("前面还有路径校验未结束，请稍后再试");
                    }
                    match PROBING.compare_exchange_weak(
                        cur,
                        cur + 1,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    ) {
                        Ok(_) => break,
                        Err(actual) => cur = actual,
                    }
                }
                let (tx, rx) = std::sync::mpsc::channel::<LaunchResult>();
                // Builder::spawn 返回 io::Result：系统线程耗尽时可失败（std::thread::spawn
                // 会直接 panic）。失败时必须归还刚占用的配额，否则配额永久泄漏。
                let spawned =
                    std::thread::Builder::new()
                        .name("qb-probe".into())
                        .spawn(move || {
                            // 线程退出（正常或阻塞 IO 终于返回）时归还配额
                            struct Slot;
                            impl Drop for Slot {
                                fn drop(&mut self) {
                                    PROBING.fetch_sub(1, Ordering::Relaxed);
                                }
                            }
                            let slot = Slot;
                            let res = match kind {
                                TargetKind::Dir => match require_existing(&target) {
                                    Ok(p) if p.is_dir() => ok("目录存在"),
                                    Ok(_) => err("该路径不是目录"),
                                    Err(e) => err(e),
                                },
                                TargetKind::File => match require_existing(&target) {
                                    Ok(p) if p.is_file() => ok("文件存在"),
                                    // 与 open_target 对齐：目录会被自动降级为「打开目录」，不算错误
                                    Ok(p) if p.is_dir() => {
                                        ok("该路径是目录，运行时会以资源管理器打开")
                                    }
                                    Ok(_) => err("该路径既不是文件也不是目录"),
                                    Err(e) => err(e),
                                },
                                TargetKind::App => match require_existing(&target) {
                                    Ok(p) if p.is_file() => ok("程序存在"),
                                    // 与 open_target 对齐：目录会被 open_file 交给资源管理器打开，不算错误
                                    Ok(p) if p.is_dir() => {
                                        ok("该路径是目录，运行时会以资源管理器打开")
                                    }
                                    Ok(_) => err("该路径既不是文件也不是目录"),
                                    Err(e) => err(e),
                                },
                                TargetKind::Url => unreachable!(),
                            };
                            let _ = tx.send(res);
                            // 显式释放：保证配额在发送结果后立刻归还，
                            // 不依赖 slot 在本作用域末尾的隐式 drop
                            drop(slot);
                        });
                if let Err(e) = spawned {
                    PROBING.fetch_sub(1, Ordering::Relaxed);
                    return err(format!("启动探测线程失败：{e}"));
                }
                match rx.recv_timeout(PROBE_TIMEOUT) {
                    Ok(res) => res,
                    Err(_) => err("路径校验超时（可能是网络盘或已断开的驱动器）"),
                }
            })
            .await
            .unwrap_or_else(|e| err(format!("校验任务异常：{e}")))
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

fn config_backup_file(app: &AppHandle<impl Runtime>) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("shortcuts.json.bak"))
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
        read_capped_text(&path).map(Some)
    })
    .await
    .map_err(|e| format!("读取任务异常：{e}"))?
}

/// 读取上一次保存前的有效配置（last-known-good 备份）。
/// 主文件缺失或内容损坏时由前端回退使用。
#[tauri::command]
async fn load_config_backup<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    let path = config_backup_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !path.exists() {
            return Ok(None);
        }
        read_capped_text(&path).map(Some)
    })
    .await
    .map_err(|e| format!("读取任务异常：{e}"))?
}

/// 原子写入文本文件：先写临时文件并落盘，再 rename 覆盖目标。
/// 中途失败会删除临时文件，避免留下半成品或损坏原文件。
fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
    // 临时文件名带唯一序号：并发写同一目标时若共用固定名，
    // 后一个 File::create 会截断前者正在写的文件，落盘内容会交错损坏。
    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config.json".to_string());
    let tmp = path.with_file_name(format!(".{file_name}.{seq}.tmp"));
    let write = (|| -> Result<(), String> {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("创建临时文件失败：{e}"))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("写入文件失败：{e}"))?;
        // 落盘失败说明数据可能未真正写入，继续 rename 会得到损坏的文件
        f.sync_all().map_err(|e| format!("同步文件到磁盘失败：{e}"))
    })();
    if let Err(e) = write {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("替换文件失败：{e}")
    })
}

/// 清扫上次异常退出遗留的临时文件。
///
/// atomic_write_text 在 rename 之前若进程被强杀，会在配置目录留下
/// `.名字.<seq>.tmp`。seq 每次递增永不复用，不清理会长期累积。
/// 只处理「以 . 开头且以 .tmp 结尾」的文件，且仅限应用自己的配置目录，
/// 不会误伤用户的其它文件。
///
/// `not_after` 是一个时间闸门：只删修改时间早于它的文件。清扫在后台线程
/// 执行，同一时刻可能有保存请求正在写临时文件，不设闸门会把它删掉，
/// 导致那次保存失败。传入「清扫任务开始时刻」即可，此后新出现的临时文件
/// 属于在途写入，留给下次启动处理。
fn cleanup_stale_temp_files(dir: &Path, not_after: std::time::SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !(name.starts_with('.') && name.ends_with(".tmp")) {
            continue;
        }
        let stale = match entry.metadata().and_then(|m| m.modified()) {
            Ok(modified) => modified < not_after,
            // 拿不到时间戳时宁可留着，避免误删在途文件
            Err(_) => false,
        };
        if stale {
            if let Err(e) = fs::remove_file(entry.path()) {
                log::warn!("清理临时文件 {} 失败：{e}", name);
            }
        }
    }
}

#[tauri::command]
async fn save_config<R: Runtime>(
    app: AppHandle<R>,
    content: String,
    skip_backup: Option<bool>,
) -> Result<(), String> {
    if let Some(msg) = validate_content_size(&content) {
        return Err(msg);
    }
    let path = config_file(&app)?;
    let backup = config_backup_file(&app)?;
    // 前端在「主文件损坏、刚从备份恢复」的回写路径会传 true：
    // 此时轮转等于用损坏的主文件覆盖掉唯一的恢复源。
    let skip_backup = skip_backup.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if skip_backup {
            atomic_write_text(&path, &content)
        } else {
            write_config_with_backup(&path, &backup, &content)
        }
    })
    .await
    .map_err(|e| format!("保存任务异常：{e}"))?
}

/// 写配置并把上一份内容转存为 last-known-good 备份。
///
/// 备份在覆盖前用 fs::copy 保留主文件当前字节：主文件若因磁盘故障/误编辑
/// 损坏，下次启动可以回退到上一版有效配置。备份失败只记日志，不影响本次保存
/// （不能因为备份写不出去就让用户丢改动）。
///
/// 主文件内容不是合法 JSON 时（损坏/半截写入）跳过轮转：坏的 `.bak`
/// 没有恢复价值，还会把上一份好的备份冲掉，留下无备份可用的状态。
/// 无法读取或超限同样按「不可信」处理。
fn write_config_with_backup(path: &Path, backup: &Path, content: &str) -> Result<(), String> {
    let mut backup_ok = false;
    if path.exists() {
        match read_capped_text(path) {
            Ok(existing) => {
                if serde_json::from_str::<serde_json::Value>(&existing).is_ok() {
                    backup_ok = true;
                } else {
                    log::warn!("现有配置不是合法 JSON，跳过备份轮转以保留上一份有效备份");
                }
            }
            Err(e) => log::warn!("读取现有配置失败，跳过备份轮转：{e}"),
        }
    }
    if backup_ok {
        if let Err(e) = fs::copy(path, backup) {
            log::warn!("备份上一份配置失败：{e}");
        }
    }
    atomic_write_text(path, content)
}

/// 更新仓库坐标，与前端 `REPO` 保持一致。
const UPDATE_REPO: &str = "YUAN207520/quick-butler";

/// GitHub release 资产的内容地址。
///
/// 传 `Accept: application/octet-stream` 会 302 到 CDN；对 API 的一次请求
/// 会计入速率限制，但 CDN 传输不计。
fn release_asset_api_url(asset_id: u64) -> String {
    format!("https://api.github.com/repos/{UPDATE_REPO}/releases/assets/{asset_id}")
}

/// 通过 GitHub API 检查更新，返回可安装的 `Update` 资源。
///
/// 为什么不用插件自带的 `plugin:updater|check`：它的端点是
/// `github.com/.../releases/latest/download/latest.json`。github.com 在部分
/// 网络下会被 DNS 解析到响应很慢的 IP，TCP 握手要等系统 SYN 重传（实测约
/// 21 秒）才落到下一个地址，而插件的 JS 命令不暴露连接超时配置。
///
/// 这里改由本命令执行同一套检查：
/// - 清单从 `api.github.com` 的资产端点取（实测稳定，且 302 后内容由 CDN 提供）；
/// - `configure_client` 把单地址连接时间压到 5 秒——hyper-util 会将该值
///   均分给每个解析出的地址，坏 IP 最多占 5 秒就换下一个，而不是干等 21 秒；
/// - 下载地址改写为同一资产端点，避开 github.com 的下载入口。
///
/// 签名校验不变：清单里的 minisign 签名仍由插件在下载后校验。
#[tauri::command]
async fn check_update_native<R: Runtime>(
    webview: tauri::Webview<R>,
    manifest_asset_id: u64,
    installer_asset_id: u64,
) -> Result<Option<serde_json::Value>, String> {
    use tauri_plugin_updater::UpdaterExt;

    let endpoint = release_asset_api_url(manifest_asset_id);
    let updater = webview
        .updater_builder()
        .endpoints(vec![
            tauri::Url::parse(&endpoint).map_err(|e| e.to_string())?
        ])
        .map_err(|e| e.to_string())?
        .header("Accept", "application/octet-stream")
        .map_err(|e| e.to_string())?
        // 检查只取几百字节的清单；连接问题由 connect_timeout 兜住，
        // 这里只是防止服务端长时间不响应
        .timeout(std::time::Duration::from_secs(30))
        .configure_client(|client| client.connect_timeout(std::time::Duration::from_secs(5)))
        .build()
        .map_err(|e| e.to_string())?;

    let Some(mut update) = updater.check().await.map_err(|e| e.to_string())? else {
        // 远端版本不比当前新，不是错误
        return Ok(None);
    };

    // 下载同样走 api 资产端点（302 到 CDN），不经过 github.com
    update.download_url =
        tauri::Url::parse(&release_asset_api_url(installer_asset_id)).map_err(|e| e.to_string())?;

    let meta = serde_json::json!({
        "currentVersion": update.current_version,
        "version": update.version,
        "date": update.date.as_ref().map(|d| d.to_string()),
        "body": update.body,
        "rawJson": update.raw_json,
    });
    let rid = webview.resources_table().add(update);
    let mut payload = meta;
    payload["rid"] = serde_json::json!(rid);
    Ok(Some(payload))
}

/// 任意层级的敏感子路径：命中即拒绝
const DENIED_SUBPATHS: [&str; 1] = ["\\appdata\\roaming\\microsoft\\windows\\start menu"];
/// 盘符根级的系统目录：仅当直接挂在盘符下才拦截。
/// 不能用子串匹配——否则 C:\Users\windows\... 这类合法路径会被误伤。
const DENIED_AT_DRIVE_ROOT: [&str; 9] = [
    "\\windows",
    "\\program files",
    "\\program files (x86)",
    "\\programdata",
    "\\$recycle.bin",
    "\\system volume information",
    "\\recovery",
    "\\boot",
    "\\perflogs",
];

/// 取出 UNC 路径里的共享名（不含服务器名）。
/// 同时支持 `\\server\share\...` 与去掉 `\\?\` 前缀后的 `unc\server\share\...`。
fn unc_share(lower: &str) -> Option<&str> {
    let rest = lower
        .strip_prefix("\\\\")
        .or_else(|| lower.strip_prefix("unc\\"))?;
    rest.split('\\').nth(1)
}

/// 是否为禁止写入的系统目录。
fn is_denied_path(p: &Path) -> bool {
    // canonicalize 结果可能带 \\?\ 前缀，统一转小写、统一分隔符后匹配。
    // 去掉 \\?\ 前缀再做盘符根判断，避免前缀导致根级识别失效。
    let mut lower = p.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
    if let Some(stripped) = lower.strip_prefix("\\\\?\\") {
        lower = stripped.to_string();
    }
    // UNC 路径（\\server\share\...）：
    //   · 管理共享（C$ / D$ / IPC$ / ADMIN$）能直达本地系统目录，
    //     且 canonicalize 不会把它解析成盘符路径，必须单独拦截
    //   · 普通共享（公司网盘等）是合法的导入导出位置，放行
    if let Some(share) = unc_share(&lower) {
        let name = share.to_ascii_lowercase();
        if name.ends_with('$') || name == "ipc$" || name == "admin$" {
            return true;
        }
    }
    if DENIED_SUBPATHS.iter().any(|d| lower.contains(d)) {
        return true;
    }
    // 盘符根级目录：形如 d:\windows 或 d:\windows\sub，
    // 要求「盘符 + 冒号 + 斜杠 + 目录名」严格对齐
    DENIED_AT_DRIVE_ROOT.iter().any(|d| {
        lower.len() > 2 && lower.as_bytes()[1] == b':' && {
            let rest = &lower[2..];
            rest == *d || rest.starts_with(&format!("{d}\\"))
        }
    })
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

    // 先按字面路径拦截一次，省掉明显的非法请求
    if is_denied_path(&path) {
        return Err("不允许写入系统目录".to_string());
    }
    // 再解析真实路径：junction / 符号链接 / 8.3 短名（如 SYSTEM~1）
    // 都能被 canonicalize 展开成最终长路径，防止通过别名绕过黑名单。
    if let Ok(real) = fs::canonicalize(&path) {
        if is_denied_path(&real) {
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
            if is_denied_path(&real_parent) {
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
///
/// 路径校验整体移入阻塞任务内、且紧邻写入执行：校验与写入之间若隔着
/// 线程池调度，攻击者可在这段窗口里用 junction / 符号链接替换目标或其父目录
/// （校验通过的是旧路径，落盘的是新链接指向的位置）。同线程内连续执行把
/// 窗口压到微秒级；句柄级彻底方案见 SECURITY.md「已知限制」。
#[tauri::command]
async fn write_text_to(path: String, content: String) -> Result<(), String> {
    if let Some(msg) = validate_content_size(&content) {
        return Err(msg);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let target = validated_config_path(&path)?;
        atomic_write_text(&target, &content)
    })
    .await
    .map_err(|e| format!("写入任务异常：{e}"))?
}

/// 从任意路径读取配置文本（导入用）。校验与读取同线程紧邻执行，理由同上。
#[tauri::command]
async fn read_text_from(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = validated_config_path(&path)?;
        // 与写入侧、启动加载共用同一上限：用户误选超大文件时直接拒绝，
        // 避免一次读入数百 MB 文本再交给 JSON.parse 卡死 WebView
        read_capped_text(&target)
    })
    .await
    .map_err(|e| format!("读取任务异常：{e}"))?
}

const AUTOSTART_RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_NAME: &str = "QuickButler";

/// 查询 HKCU Run 项是否存在。直接读注册表而不是解析 `reg query` 的输出：
/// 注册表 API 的「值不存在」是稳定的错误码（NotFound），与系统语言无关；
/// 而原先匹配 reg.exe stderr 文案的方案在非中文/英文 Windows 上会失效
///（德语、日语等系统文案不同），导致「关不掉一个本就没开启的自启」。
#[cfg(windows)]
fn autostart_is_enabled_named(name: &str) -> Result<bool, String> {
    use winreg::enums::KEY_READ;
    use winreg::RegKey;

    let hkcu = RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let key = match hkcu.open_subkey_with_flags(AUTOSTART_RUN_KEY, KEY_READ) {
        Ok(k) => k,
        // Run 键不存在 = 没有任何自启项，等价于未开启
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("读取注册表失败：{e}")),
    };
    match key.get_value::<String, _>(name) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("读取注册表值失败：{e}")),
    }
}

/// 设置或取消自启。开启时写入当前可执行文件路径（带引号，兼容含空格路径）。
#[cfg(windows)]
fn autostart_set_named(name: &str, enabled: bool) -> Result<(), String> {
    use winreg::enums::{KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    let hkcu = RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("无法定位程序路径：{e}"))?;
        let (key, _) = hkcu
            .create_subkey(AUTOSTART_RUN_KEY)
            .map_err(|e| format!("打开注册表自启项失败：{e}"))?;
        key.set_value(name, &format!("\"{}\"", exe.display()))
            .map_err(|e| format!("写入注册表失败：{e}"))
    } else {
        let key = match hkcu.open_subkey_with_flags(AUTOSTART_RUN_KEY, KEY_READ | KEY_WRITE) {
            Ok(k) => k,
            // Run 键本就不存在：视为「已处于关闭状态」，与「未找到值」同样处理
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("打开注册表自启项失败：{e}")),
        };
        match key.delete_value(name) {
            Ok(()) => Ok(()),
            // 值本来就不存在：属于「已处于关闭状态」，视为成功，
            // 否则用户永远关不掉一个本来就未开启的自启项
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("删除注册表值失败：{e}")),
        }
    }
}

/// 非 Windows 平台：本应用仅发行 Windows 版，给出明确错误而不是编译失败。
#[cfg(not(windows))]
fn autostart_is_enabled_named(_name: &str) -> Result<bool, String> {
    Err("仅 Windows 支持开机自启动".to_string())
}

#[cfg(not(windows))]
fn autostart_set_named(_name: &str, _enabled: bool) -> Result<(), String> {
    Err("仅 Windows 支持开机自启动".to_string())
}

/// 查询是否已设置为开机自启动（HKCU Run 项是否存在）。
#[tauri::command]
async fn get_autostart() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| autostart_is_enabled_named(AUTOSTART_NAME))
        .await
        .map_err(|e| format!("查询任务异常：{e}"))?
}

/// 设置或取消开机自启动。开启时写入当前可执行文件路径。
#[tauri::command]
async fn set_autostart(enabled: bool) -> Result<LaunchResult, String> {
    tauri::async_runtime::spawn_blocking(move || autostart_set_named(AUTOSTART_NAME, enabled))
        .await
        .map_err(|e| format!("设置任务异常：{e}"))?
        .map(|()| {
            if enabled {
                ok("已开启开机自启动")
            } else {
                ok("已关闭开机自启动")
            }
        })
}

/// 在资源管理器中定位并选中当前程序所在的文件夹。
#[tauri::command]
async fn open_app_folder() -> LaunchResult {
    match tauri::async_runtime::spawn_blocking(|| {
        let exe = std::env::current_exe()?;
        open_explorer(&exe, true)
    })
    .await
    {
        Ok(Ok(_)) => ok("已打开程序所在文件夹"),
        Ok(Err(e)) => err(format!("打开文件夹失败：{e}")),
        Err(e) => err(format!("打开任务异常：{e}")),
    }
}

/// 首帧渲染完成后由前端调用，显示主窗口，避免启动时看到空白或闪烁。
///
/// 必须同时 unminimize：从更新安装器重启时，新进程的窗口可能带着
/// 最小化状态启动，此时只 show() 不会还原——窗口会一直缩在任务栏，
/// 用户看到的现象就是「更新完了却没重启」。
#[tauri::command]
fn show_main_window<R: Runtime>(app: AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// 最近一次「非最大化」时的窗口几何，仅存在内存中：
/// 关闭时若窗口已最大化，用它作为下次还原的目标尺寸。
static RESTORE_GEOMETRY: Mutex<Option<WindowState>> = Mutex::new(None);

/// 恢复窗口尺寸的合理上下限：过小会导致界面不可用，
/// 过大则可能是异常数据（如多屏拔插后的超宽分辨率）。
const MIN_WINDOW_W: i32 = 320;
const MIN_WINDOW_H: i32 = 240;
const MAX_WINDOW_DIM: i32 = 10000;
/// 判定「窗口仍在屏幕内」所需的最小可见交集，
/// 避免只露出一两像素的窗口被当成有效位置。
const MIN_VISIBLE_OVERLAP_W: i32 = 80;
const MIN_VISIBLE_OVERLAP_H: i32 = 40;

/// 保存的窗口几何信息（物理像素）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// 矩形区域（物理像素），用于判断窗口是否仍落在某个显示器内。
#[derive(Debug, Clone, Copy)]
struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// 两个矩形是否有足够大的可见交集。
/// 要求宽、高两个方向都达到最小可见阈值（避免窗口只剩一条细边时
/// 仍被判定为可见），否则视为已移出屏幕并回退到默认位置。
///
/// 用 saturating_add：x/width 来自可被手工篡改的 window-state.json，
/// 极端值下普通加法在 debug 构建会 panic、release 构建会回绕出错。
fn rects_overlap_enough(win: Rect, screen: Rect) -> bool {
    let overlap_w = win
        .x
        .saturating_add(win.width)
        .min(screen.x.saturating_add(screen.width))
        .saturating_sub(win.x.max(screen.x));
    let overlap_h = win
        .y
        .saturating_add(win.height)
        .min(screen.y.saturating_add(screen.height))
        .saturating_sub(win.y.max(screen.y));
    overlap_w >= MIN_VISIBLE_OVERLAP_W && overlap_h >= MIN_VISIBLE_OVERLAP_H
}

/// 窗口位置是否仍在任意显示器上。没有显示器信息时按「在屏内」处理，
/// 宁可按保存的位置恢复，也不要因为读不到显示器就放弃用户设置。
fn is_on_any_screen(state: WindowState, screens: &[Rect]) -> bool {
    if screens.is_empty() {
        return true;
    }
    let win = Rect {
        x: state.x,
        y: state.y,
        width: state
            .width
            .clamp(MIN_WINDOW_W as u32, MAX_WINDOW_DIM as u32) as i32,
        height: state
            .height
            .clamp(MIN_WINDOW_H as u32, MAX_WINDOW_DIM as u32) as i32,
    };
    screens
        .iter()
        .any(|screen| rects_overlap_enough(win, *screen))
}

fn window_state_file(app: &AppHandle<impl Runtime>) -> Option<PathBuf> {
    Some(app_data_dir(app).ok()?.join("window-state.json"))
}

fn load_window_state(app: &AppHandle<impl Runtime>) -> Option<WindowState> {
    let path = window_state_file(app)?;
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        // 文件不存在是新装/首次运行的正常情况，静默回退默认几何
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            log::warn!("窗口状态读取失败，按默认几何启动：{e}");
            return None;
        }
    };
    match serde_json::from_str(&raw) {
        Ok(state) => Some(state),
        Err(e) => {
            log::warn!("窗口状态内容损坏，按默认几何启动：{e}");
            None
        }
    }
}

fn persist_window_state(app: &AppHandle<impl Runtime>, state: WindowState) {
    let Some(path) = window_state_file(app) else {
        log::warn!("窗口状态未保存：无法定位配置目录");
        return;
    };
    let Ok(raw) = serde_json::to_string(&state) else {
        log::warn!("窗口状态未保存：序列化失败");
        return;
    };
    // 用原子写入避免断电时留下损坏的 json，导致下次启动窗口位置异常
    if let Err(e) = atomic_write_text(&path, &raw) {
        log::warn!("窗口状态未保存：{e}");
    }
}

/// 上次窗口状态落盘时使用的还原几何。
///
/// 窗口关闭与进程退出会各触发一次写盘，内容通常完全相同；而
/// atomic_write_text 含 fsync，在事件循环线程上重复执行会让关闭卡顿
/// （慢盘或杀软扫描时尤其明显）。记住上次写过的值，内容未变就跳过。
static LAST_PERSISTED_STATE: OnceLock<Mutex<Option<WindowState>>> = OnceLock::new();

/// 只在内容变化时写盘。
fn persist_window_state_if_changed(app: &AppHandle<impl Runtime>, state: WindowState) {
    let cache = LAST_PERSISTED_STATE.get_or_init(|| Mutex::new(None));
    let mut unchanged = false;
    if let Ok(mut guard) = cache.lock() {
        unchanged = *guard == Some(state);
        *guard = Some(state);
    }
    if unchanged {
        // 缓存只说明「上次写过」，磁盘文件可能已被清理工具或用户删掉。
        // 目录不存在时 window_state_file 仍会返回路径，故直接查文件本身。
        let on_disk = window_state_file(app).is_some_and(|p| p.exists());
        if on_disk {
            return;
        }
    }
    persist_window_state(app, state);
}

/// 采集当前窗口几何信息。
/// 最小化时 Windows 报告的几何是退化值（位置 -32000、尺寸极小的占位值），
/// 直接保存会让下次启动得到一个奇形怪状的小窗；因此最小化时返回 None，
/// 调用方保留上一次的有效几何。
fn capture_window_state(win: &tauri::WebviewWindow<impl Runtime>) -> Option<WindowState> {
    if win.is_minimized().unwrap_or(false) {
        return None;
    }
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

/// 安装 panic 钩子：把 panic 信息写入日志文件与崩溃文件，便于事后定位。
///
/// release 构建 `panic = "abort"`，panic 现场无法通过界面呈现；无控制台子系统下
/// 默认的 stderr 输出也丢失。这里同时：
/// 1. 通过 log::error! 写入滚动日志（需日志器已初始化，否则为 no-op）；
/// 2. 追加一份到 `%APPDATA%\com.ptv1.quickbutler\crash.log`，
///    日志器尚未初始化时（启动极早期）也能留下记录；
/// 3. 仍调用默认钩子，保留 debug 构建的控制台输出。
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info.payload();
        let msg = payload
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
            .unwrap_or("<non-string panic payload>");
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown location>".to_string());
        let line = format!("[panic] {location}: {msg}");
        log::error!("{line}");
        // 崩溃文件独立于日志器：启动极早期的 panic 时日志目录可能尚不存在
        if let Some(dir) = std::env::var_os("APPDATA").map(PathBuf::from) {
            let dir = dir.join("com.ptv1.quickbutler");
            let _ = fs::create_dir_all(&dir);
            if let Ok(mut f) = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("crash.log"))
            {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let _ = writeln!(f, "[{ts}] {line}");
            }
        }
        default_hook(info);
    }));
}

/// 折叠日志消息中的换行：日志器逐条按行输出，原始换行会让一条记录
/// 伪造出多条日志（error.stack 天然带换行），污染诊断文件。
fn sanitize_log_line(message: &str) -> String {
    message
        .chars()
        .take(2000)
        .collect::<String>()
        .replace("\r\n", "\\n")
        .replace(['\r', '\n'], "\\n")
}

/// 前端错误转发：把 window.onerror / unhandledrejection 的摘要写进同一份
/// 日志文件。只接收有限长度的纯文本，不接受任意结构化内容，避免成为写入通道。
#[tauri::command]
fn log_frontend_error(message: String) {
    log::error!(target: "frontend", "{}", sanitize_log_line(&message));
}

/// 在文件管理器中打开应用日志目录（「关于」对话框的诊断入口）。
#[tauri::command]
async fn open_log_dir<R: Runtime>(app: AppHandle<R>) -> LaunchResult {
    match app.path().app_log_dir() {
        Ok(dir) => {
            // 日志插件初始化时已建目录；若被用户删除则尽力补建（失败不单独报错，
            // 由 open_explorer 给出具体的打开失败原因）
            let _ = fs::create_dir_all(&dir);
            let path = dir.clone();
            match tauri::async_runtime::spawn_blocking(move || open_explorer(&path, false)).await {
                Ok(Ok(_)) => ok(format!("已打开日志目录 {}", dir.display())),
                Ok(Err(e)) => err(format!("打开日志目录失败：{e}")),
                Err(e) => err(format!("打开任务异常：{e}")),
            }
        }
        Err(e) => err(format!("无法定位日志目录：{e}")),
    }
}

pub fn run() {
    // 恐慌钩子必须在任何可能 panic 的代码之前安装。日志器由 tauri-plugin-log
    // 在 setup 中初始化；钩子在此处仅依赖 log 宏（无日志器时是空操作），
    // 所以顺序无碍，但为保证 panic 文件一定写出，把它放在最前。
    install_panic_hook();

    tauri::Builder::default()
        // 日志：写到 AppData\Local\com.ptv1.quickbutler\logs\quick-butler.log，
        // 单文件 1MB、保留最近 5 份（轮转文件名带日期时间）。
        // 桌面 release 是无控制台子系统，eprintln! 无处可去；落盘日志是
        // 崩溃诊断与用户反馈的唯一可靠通道（配合「关于」里的打开日志目录）。
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .max_file_size(1_000_000)
                .rotation_strategy(RotationStrategy::KeepSome(5))
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .targets([
                    Target::new(LogTargetKind::Stdout),
                    Target::new(LogTargetKind::LogDir {
                        file_name: Some("quick-butler".into()),
                    }),
                ])
                .build(),
        )
        // 单实例必须最先注册：第二个进程启动时会把已有窗口带到前台后立刻退出，
        // 避免多个进程同时写 shortcuts.json 互相覆盖。
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                // 先 unminimize 再 show：反过来在最小化状态下不会真正还原
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // 应用内下载安装更新：updater 负责下载、签名校验与拉起安装器
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // 兜底：窗口配置为 visible:false，正常流程由前端首帧后调用
            // show_main_window 显示。若前端加载失败（资源损坏、JS 崩溃、
            // WebView2 异常），窗口会永远不出现——用户只看到一个在后台运行的进程。
            // 启动 3 秒后若仍未显示，强制弹出，宁可闪一下也不让应用「看不见」。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                if let Some(win) = handle.get_webview_window("main") {
                    // 最小化的窗口 is_visible() 也是 true，两条都要查：
                    // 前者是前端加载失败的兜底，后者是更新重启时残留的最小化状态
                    let hidden = !win.is_visible().unwrap_or(true);
                    let minimized = win.is_minimized().unwrap_or(false);
                    if hidden || minimized {
                        let _ = win.unminimize();
                        let _ = win.show();
                    }
                }
            });
            // 清扫上次异常退出可能遗留的临时文件（见 cleanup_stale_temp_files）。
            // 放到后台线程：read_dir + remove_file 在慢盘上同样是阻塞 IO。
            // 闸门取「此刻」：本会话之后写入的临时文件属于在途保存，不能删。
            let sweep_before = std::time::SystemTime::now();
            if let Ok(dir) = app_data_dir(app.handle()) {
                std::thread::spawn(move || cleanup_stale_temp_files(&dir, sweep_before));
            }
            // 恢复上次的窗口尺寸/位置；若上次坐标已不在任何显示器内（如拔掉副屏），
            // 则跳过位置恢复，让窗口按配置居中，避免跑到屏幕外。
            let restored = load_window_state(app.handle());
            if let Some(state) = restored {
                if let Some(win) = app.get_webview_window("main") {
                    let width = state
                        .width
                        .clamp(MIN_WINDOW_W as u32, MAX_WINDOW_DIM as u32)
                        as i32;
                    let height = state
                        .height
                        .clamp(MIN_WINDOW_H as u32, MAX_WINDOW_DIM as u32)
                        as i32;
                    // 只要窗口与任一显示器有足够的可见交集，就认为坐标有效
                    let on_screen = app
                        .available_monitors()
                        .map(|monitors| {
                            let screens: Vec<Rect> = monitors
                                .iter()
                                .map(|m| {
                                    let p = m.position();
                                    let s = m.size();
                                    Rect {
                                        x: p.x,
                                        y: p.y,
                                        width: s.width as i32,
                                        height: s.height as i32,
                                    }
                                })
                                .collect();
                            is_on_any_screen(state, &screens)
                        })
                        .unwrap_or(true);
                    if on_screen {
                        let _ = win.set_size(PhysicalSize::new(width as u32, height as u32));
                        let _ = win.set_position(PhysicalPosition::new(state.x, state.y));
                    }
                    if state.maximized {
                        let _ = win.maximize();
                    }
                    // 文件里的几何按设计始终是「非最大化」时的尺寸，因此无论本次
                    // 是否最大化启动都要记入内存：否则最大化启动且从未还原过时，
                    // 关闭时没有可用的还原尺寸，会把全屏尺寸写进文件，下次点
                    // 「向下还原」就会得到一个铺满屏幕的普通窗口。
                    if let Ok(mut guard) = RESTORE_GEOMETRY.lock() {
                        *guard = Some(WindowState {
                            maximized: false,
                            ..state
                        });
                    }
                }
            } else if let Some(win) = app.get_webview_window("main") {
                // 首次运行：没有保存的几何，用配置里的初始尺寸作为「非最大化」
                // 还原目标。否则用户一上来就最大化再关闭，关闭时没有可用的还原
                // 尺寸，最大化后的全屏尺寸会被当作普通几何落盘，下次点「向下还原」
                // 就得到一个铺满屏幕的窗口。
                if let Some(state) = capture_window_state(&win) {
                    if let Ok(mut guard) = RESTORE_GEOMETRY.lock() {
                        *guard = Some(WindowState {
                            maximized: false,
                            ..state
                        });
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
                            persist_window_state_if_changed(&app, state);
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
            load_config_backup,
            save_config,
            write_text_to,
            read_text_from,
            get_autostart,
            set_autostart,
            open_app_folder,
            check_update_native,
            log_frontend_error,
            open_log_dir,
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
                        persist_window_state_if_changed(app, state);
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_content_size_accepts_normal_config() {
        assert!(validate_content_size("{\"groups\":[]}").is_none());
        assert!(validate_content_size("").is_none());
    }

    #[test]
    fn validate_content_size_accepts_exactly_at_limit() {
        let at_limit = "x".repeat(MAX_CONFIG_BYTES);
        assert!(validate_content_size(&at_limit).is_none());
    }

    #[test]
    fn validate_content_size_rejects_oversized_payload() {
        let over = "x".repeat(MAX_CONFIG_BYTES + 1);
        let msg = validate_content_size(&over).expect("超限应被拒绝");
        assert!(msg.contains("内容过大"));
        assert!(msg.contains(&MAX_CONFIG_BYTES.to_string()));
    }

    #[test]
    fn directly_executable_recognizes_exe_and_com() {
        assert!(is_directly_executable(Path::new("C:\\App\\tool.exe")));
        assert!(is_directly_executable(Path::new("C:\\App\\tool.COM")));
        assert!(is_directly_executable(Path::new("C:\\App\\tool.Exe")));
    }

    #[test]
    fn directly_executable_rejects_shell_targets() {
        for name in [
            "script.bat",
            "link.lnk",
            "console.msc",
            "panel.cpl",
            "notes.txt",
            "noext",
        ] {
            assert!(
                !is_directly_executable(Path::new(name)),
                "{name} 不应被当作可执行映像"
            );
        }
    }

    #[test]
    fn atomic_write_creates_file_with_content() {
        let dir = std::env::temp_dir().join(format!("qb_atomic_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");

        atomic_write_text(&path, "{\"a\":1}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"a\":1}");

        // 覆盖写应替换旧内容且不留临时文件
        atomic_write_text(&path, "{\"a\":2}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"a\":2}");
        // 临时文件名为 .{文件名}.{序号}.tmp，需按目录扫描确认无残留，
        // 不能只检查某个固定名（那样断言恒真，测不出清理逻辑失效）
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "临时文件未清理：{leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    /// 清扫只应删掉「点开头 + .tmp 结尾」的残留，不能碰正常配置与用户文件。
    #[test]
    fn cleanup_removes_only_stale_temp_files() {
        let dir = std::env::temp_dir().join(format!("qb_cleanup_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();

        // 应当被清理：atomic_write_text 被强杀时留下的形式
        let stale = [".shortcuts.json.0.tmp", ".window-state.json.7.tmp"];
        for name in stale {
            fs::write(dir.join(name), "partial").unwrap();
        }
        // 应当保留：正常配置、普通 json、名称里含 tmp 但不符合模式的文件
        let keep = [
            "shortcuts.json",
            "window-state.json",
            "notes.txt",
            "tmpfile.json",
            "archive.tmp.bak",
        ];
        for name in keep {
            fs::write(dir.join(name), "keep").unwrap();
        }

        // 文件是三秒内刚写下的，闸门取「未来」才能确定地判为遗留；
        // 若取 now()，文件系统的粗粒度时间戳可能让两者相等而逃过清理
        cleanup_stale_temp_files(
            &dir,
            std::time::SystemTime::now() + std::time::Duration::from_secs(60),
        );

        for name in stale {
            assert!(!dir.join(name).exists(), "遗留临时文件未删除：{name}");
        }
        for name in keep {
            assert!(dir.join(name).exists(), "正常文件被误删：{name}");
        }

        let _ = fs::remove_dir_all(&dir);
    }

    /// 时间闸门之后的临时文件属于在途保存，清扫必须放过。
    ///
    /// 清扫在后台线程跑，同一时刻可能有 save_config 正写到一半；
    /// 删掉它的临时文件会让那次保存失败。
    #[test]
    fn cleanup_skips_temp_files_created_after_gate() {
        let dir = std::env::temp_dir().join(format!("qb_cleanup_gate_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let in_flight = ".shortcuts.json.9.tmp";
        fs::write(dir.join(in_flight), "writing").unwrap();
        // 闸门早于文件创建时间 → 文件被视为在途，不能删
        let gate = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        cleanup_stale_temp_files(&dir, gate);
        assert!(dir.join(in_flight).exists(), "在途临时文件被误删");

        // 闸门晚于文件创建时间 → 视为上次遗留，应当清掉
        let gate = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        cleanup_stale_temp_files(&dir, gate);
        assert!(!dir.join(in_flight).exists(), "遗留临时文件未删除");

        let _ = fs::remove_dir_all(&dir);
    }

    /// 目录不存在时清扫不应 panic（首次运行时配置目录可能尚未创建）。
    #[test]
    fn cleanup_handles_missing_directory() {
        let dir = std::env::temp_dir().join(format!("qb_cleanup_missing_{}", std::process::id()));
        cleanup_stale_temp_files(&dir, std::time::SystemTime::now());
    }

    #[test]
    fn rects_overlap_requires_meaningful_intersection() {
        let screen = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        // 完整落在屏幕内
        assert!(rects_overlap_enough(
            Rect {
                x: 100,
                y: 100,
                width: 400,
                height: 300,
            },
            screen
        ));
        // 完全在屏幕外
        assert!(!rects_overlap_enough(
            Rect {
                x: 3000,
                y: 0,
                width: 400,
                height: 300,
            },
            screen
        ));
        // 只露出不足阈值的一条边，视为不可见
        assert!(!rects_overlap_enough(
            Rect {
                x: -390,
                y: 100,
                width: 400,
                height: 300,
            },
            screen
        ));
    }

    /// 窗口几何来自可被手工篡改的 window-state.json，极端坐标不能 panic。
    #[test]
    fn overlap_does_not_overflow_on_extreme_coordinates() {
        let screen = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        // x + width 会超出 i32 上限：旧实现 debug 下 panic，release 下回绕
        assert!(!rects_overlap_enough(
            Rect {
                x: i32::MAX - 10,
                y: 100,
                width: 400,
                height: 300,
            },
            screen
        ));
        assert!(!rects_overlap_enough(
            Rect {
                x: 100,
                y: 100,
                width: 400,
                height: 300,
            },
            Rect {
                x: i32::MIN,
                y: i32::MIN,
                width: i32::MAX,
                height: i32::MAX,
            }
        ));
    }

    #[test]
    fn on_screen_false_when_all_displays_are_gone() {
        let state = WindowState {
            x: 5000,
            y: 5000,
            width: 900,
            height: 600,
            maximized: false,
        };
        let screens = [Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        assert!(!is_on_any_screen(state, &screens));
    }

    #[test]
    fn on_screen_accepts_second_monitor() {
        let state = WindowState {
            x: 2000,
            y: 100,
            width: 900,
            height: 600,
            maximized: false,
        };
        let screens = [
            Rect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            Rect {
                x: 1920,
                y: 0,
                width: 1920,
                height: 1080,
            },
        ];
        assert!(is_on_any_screen(state, &screens));
    }

    #[test]
    fn on_screen_defaults_to_visible_without_monitor_data() {
        let state = WindowState {
            x: 10,
            y: 10,
            width: 900,
            height: 600,
            maximized: false,
        };
        assert!(is_on_any_screen(state, &[]));
    }

    #[test]
    fn window_state_offscreen_is_clamped_before_overlap_check() {
        // 异常超大的保存尺寸被 clamp 后仍应能正常参与交集判断
        let state = WindowState {
            x: 0,
            y: 0,
            width: 999_999,
            height: 999_999,
            maximized: false,
        };
        let screens = [Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        assert!(is_on_any_screen(state, &screens));
    }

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
        // ftp 不在白名单：与 opener 插件默认 scope 保持一致
        assert!(!is_url("ftp://host"));
        assert!(!is_url("javascript:alert(1)"));
        assert!(!is_url("file:///C:/Windows"));
        assert!(!is_url("C:\\Windows\\notepad.exe"));
        assert!(!is_url(""));
        // 严格解析后，前缀残缺 / 无主机名 / 内嵌控制字符都不再被误判为合法
        assert!(!is_url("https://"));
        assert!(!is_url("https://:80"));
        assert!(!is_url("https://a\nb"));
        assert!(!is_url("http://example.com:99999"));
        assert!(is_url("  https://example.com/path  "));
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
    fn require_kind_reports_file_and_dir() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let (file, is_dir) = require_existing_kind(&format!("{windir}\\System32\\notepad.exe"))
            .expect("notepad.exe 应该存在");
        assert!(!is_dir);
        assert!(file.is_file());

        let (dir, is_dir) = require_existing_kind(&windir).expect("Windows 目录应该存在");
        assert!(is_dir);
        assert!(dir.is_dir());
    }

    #[test]
    fn require_kind_rejects_missing_path() {
        assert!(require_existing_kind("Z:\\definitely\\not\\here.txt").is_err());
        assert!(require_existing_kind("   ").is_err());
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
        assert_eq!(
            expand("%THIS_VAR_SHOULD_NOT_EXIST_12345%\\x"),
            "%THIS_VAR_SHOULD_NOT_EXIST_12345%\\x"
        );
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
    fn work_dir_placeholder_is_expanded_before_check() {
        // 工作目录与 target 使用同一套占位符展开：%USERPROFILE% 应解析成真实目录
        let home = std::env::var("USERPROFILE").expect("USERPROFILE 应存在");
        let expanded = expand("%USERPROFILE%");
        assert_eq!(expanded, home);
        assert!(Path::new(&expanded).is_dir(), "展开后的用户目录应存在");
    }

    #[test]
    fn read_capped_text_rejects_oversized_file() {
        // load_config 与 read_text_from 共用此函数：超限必须在读取前拦住
        let dir = std::env::temp_dir().join(format!("qb_cap_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("big.json");
        fs::write(&path, "x".repeat(MAX_CONFIG_BYTES + 1)).unwrap();

        let err = read_capped_text(&path).expect_err("超限文件应被拒绝");
        assert!(err.contains("配置文件过大"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_capped_text_passes_normal_file() {
        let dir = std::env::temp_dir().join(format!("qb_cap_ok_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("ok.json");
        fs::write(&path, "{\"a\":1}").unwrap();

        assert_eq!(read_capped_text(&path).unwrap(), "{\"a\":1}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_capped_text_rejects_non_utf8() {
        // GBK 编码的「中文」：不是合法 UTF-8，应给出可读错误而不是 panic
        let dir = std::env::temp_dir().join(format!("qb_cap_gbk_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("gbk.json");
        fs::write(&path, [0xD6, 0xD0, 0xCE, 0xC4]).unwrap();

        let err = read_capped_text(&path).expect_err("非 UTF-8 文件应被拒绝");
        assert!(err.contains("UTF-8"), "错误信息应说明编码问题：{err}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_text_from_rejects_oversized_file() {
        let dir = std::env::temp_dir().join(format!("qb_read_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("big.json");
        // 略超上限，验证读取侧与写入侧使用同一约束
        let payload = "x".repeat(MAX_CONFIG_BYTES + 1);
        fs::write(&path, payload).unwrap();

        let res = tauri::async_runtime::block_on(read_text_from(path.display().to_string()));
        let err = res.expect_err("超限文件应被拒绝");
        assert!(err.contains("配置文件过大"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_text_from_accepts_normal_file() {
        let dir = std::env::temp_dir().join(format!("qb_read_ok_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("ok.json");
        fs::write(&path, "{\"version\":1}").unwrap();

        let res = tauri::async_runtime::block_on(read_text_from(path.display().to_string()));
        assert_eq!(res.unwrap(), "{\"version\":1}");

        let _ = fs::remove_dir_all(&dir);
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
    fn denied_path_blocks_drive_root_system_dirs() {
        assert!(is_denied_path(Path::new("C:\\Windows\\System32\\x.json")));
        assert!(is_denied_path(Path::new("d:/windows/x.json")));
        assert!(is_denied_path(Path::new("C:\\Program Files\\App\\x.json")));
        assert!(is_denied_path(Path::new("C:\\ProgramData\\x.json")));
        assert!(is_denied_path(Path::new("C:\\$Recycle.Bin\\x.json")));
        // canonicalize 常见的 \\?\ 长路径前缀也要能识别
        assert!(is_denied_path(Path::new("\\\\?\\C:\\Windows\\x.json")));
    }

    #[test]
    fn denied_path_allows_user_dirs_with_similar_names() {
        // 关键回归：C:\Users\windows\... 之类的合法路径不能被根级规则误伤
        assert!(!is_denied_path(Path::new("C:\\Users\\windows\\a.json")));
        assert!(!is_denied_path(Path::new(
            "C:\\Users\\me\\program files\\a.json"
        )));
        assert!(!is_denied_path(Path::new(
            "D:\\projects\\programdata\\backup.json"
        )));
        assert!(!is_denied_path(Path::new(
            "C:\\Users\\me\\Desktop\\快捷管家配置.json"
        )));
    }

    #[test]
    fn denied_path_blocks_start_menu_anywhere() {
        assert!(is_denied_path(Path::new(
            "C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\x.json"
        )));
    }

    #[test]
    fn denied_path_blocks_unc_admin_shares() {
        // 管理共享直达本地盘根（\\localhost\c$\Windows），canonicalize 不展开，
        // 必须按共享名单独拦截
        assert!(is_denied_path(Path::new(
            "\\\\localhost\\c$\\Windows\\System32\\x.json"
        )));
        assert!(is_denied_path(Path::new("\\\\server\\d$\\x.json")));
        assert!(is_denied_path(Path::new("\\\\server\\IPC$\\x.json")));
        assert!(is_denied_path(Path::new("\\\\server\\ADMIN$\\x.json")));
        // 带 \\?\ 前缀的 UNC 规范化形式
        assert!(is_denied_path(Path::new(
            "\\\\?\\UNC\\server\\c$\\Windows\\x.json"
        )));
    }

    #[test]
    fn denied_path_allows_normal_unc_shares() {
        // 公司网盘是合法的导入导出位置，不能一律拒绝
        assert!(!is_denied_path(Path::new("\\\\server\\share\\backup.json")));
        assert!(!is_denied_path(Path::new(
            "\\\\fileserver\\team-share\\config\\x.json"
        )));
    }

    #[test]
    fn denied_path_allows_local_drive_paths() {
        assert!(!is_denied_path(Path::new(
            "D:\\Projects\\quick-butler\\cfg.json"
        )));
        assert!(!is_denied_path(Path::new(
            "C:\\Users\\me\\Documents\\x.json"
        )));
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
            ..base.clone()
        };
        assert!(validate_launch_args(&work_dir_long).is_some());

        // 导入的配置可绕过界面校验，启动入口必须再挡一次超长目标
        let target_long = LaunchRequest {
            target: "x".repeat(MAX_TARGET_LEN + 1),
            ..base
        };
        assert!(validate_launch_args(&target_long).is_some());
    }

    /// 自启开关的完整往返：开启 → 查询为真 → 关闭 → 查询为假 → 再关一次
    /// 仍成功（幂等）。使用带进程 id 的测试值名，绝不触碰真实的 QuickButler 项。
    /// 验证的核心是「值不存在时关闭也成功」不依赖系统语言文案。
    #[cfg(windows)]
    #[test]
    fn autostart_roundtrip_is_language_independent() {
        let name = format!("QuickButlerTest_{}", std::process::id());

        // 前置清理：上一轮异常中断可能遗留测试值
        let _ = autostart_set_named(&name, false);
        assert!(
            !autostart_is_enabled_named(&name).unwrap(),
            "初始应为未开启"
        );

        autostart_set_named(&name, true).unwrap();
        assert!(
            autostart_is_enabled_named(&name).unwrap(),
            "开启后应查询为真"
        );

        autostart_set_named(&name, false).unwrap();
        assert!(
            !autostart_is_enabled_named(&name).unwrap(),
            "关闭后应查询为假"
        );

        // 值本就不存在时再关闭一次仍返回成功（原先依赖本地化 stderr 文案的缺陷点）
        autostart_set_named(&name, false).expect("重复关闭应幂等成功");
    }

    /// 保存配置时把上一份内容转存为备份；备份失败不影响本次保存。
    #[test]
    fn save_config_rotates_last_known_good_backup() {
        let dir = std::env::temp_dir().join(format!("qb_backup_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("shortcuts.json");
        let backup = dir.join("shortcuts.json.bak");

        // 首次保存：主文件不存在，不应凭空产生备份
        write_config_with_backup(&path, &backup, "{\"generation\":1}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"generation\":1}");
        assert!(!backup.exists(), "首次保存前无旧文件，不应生成备份");

        // 第二次保存：上一代内容应进入备份，主文件变成新内容
        write_config_with_backup(&path, &backup, "{\"generation\":2}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"generation\":2}");
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            "{\"generation\":1}",
            "备份应保留上一代内容"
        );

        // 第三次：备份轮转到第二代
        write_config_with_backup(&path, &backup, "{\"generation\":3}").unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{\"generation\":2}");

        let _ = fs::remove_dir_all(&dir);
    }

    /// 主文件损坏（不是合法 JSON）时轮转必须跳过：否则坏的 `.bak` 会
    /// 覆盖掉上一份有效备份，恰好在最需要恢复时把退路弄丢。
    #[test]
    fn backup_rotation_skips_corrupt_main_file() {
        let dir = std::env::temp_dir().join(format!("qb_backup_corrupt_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("shortcuts.json");
        let backup = dir.join("shortcuts.json.bak");

        // 已有上一代有效备份；主文件被改坏（半截 JSON）
        fs::write(&backup, "{\"generation\":1}").unwrap();
        fs::write(&path, "{\"generation\":").unwrap();

        write_config_with_backup(&path, &backup, "{\"generation\":3}").unwrap();

        // 主文件被新内容修复，备份保持为旧的完整内容，不被坏文件覆盖
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"generation\":3}");
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            "{\"generation\":1}",
            "坏主文件不应覆盖 last-known-good 备份"
        );

        // 修复后的下一轮保存恢复正常轮转
        write_config_with_backup(&path, &backup, "{\"generation\":4}").unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{\"generation\":3}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_log_line_folds_newlines_and_caps_length() {
        // CRLF 折叠为一个字面量 \n，单独的 CR/LF 也折叠
        assert_eq!(sanitize_log_line("a\r\nb"), "a\\nb");
        assert_eq!(sanitize_log_line("a\rb\nc"), "a\\nb\\nc");
        assert_eq!(sanitize_log_line("单行消息"), "单行消息");

        // 超长消息截断到 2000 字符（按字符而非字节，中文不会被切断）
        let long = "错".repeat(2500);
        assert_eq!(sanitize_log_line(&long).chars().count(), 2000);
    }
}
