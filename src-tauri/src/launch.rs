//! 启动/探测目标：把配置里的按钮目标（URL、目录、文件、应用）交给系统打开。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::{AppHandle, Runtime};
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

pub(crate) fn err(msg: impl Into<String>) -> LaunchResult {
    LaunchResult {
        ok: false,
        message: msg.into(),
    }
}

pub(crate) fn ok(msg: impl Into<String>) -> LaunchResult {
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
    // 与 is_url 的判定口径保持一致：控制字符（换行、制表符等）会污染
    // 日志（一条记录被拆成多行），也可能在命令行拼接时产生歧义，直接拒绝。
    // 参数经 Command::args 传给 CreateProcess，不存在 shell 解释，这里
    // 只是不给日志注入与歧义留口子。
    if req.args.iter().any(|a| a.chars().any(|c| c.is_control())) {
        return Some("启动参数包含控制字符（换行、制表符等）".to_string());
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
pub(crate) fn expand(raw: &str) -> String {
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
///
/// 返回值刻意保留与 `spawn` 相同的类型：调用方只关心能否启动。
/// 路径含 `"` 时拒绝——这类路径无法通过引号包裹安全表达，原样拼接
/// 会让 explorer 的命令行被提前截断（虽然当前所有调用点的路径都来自
/// 系统 API 或用户自己的配置，属于防御性校验）。
pub(crate) fn open_explorer(path: &Path, select: bool) -> std::io::Result<std::process::Child> {
    let raw = path.to_string_lossy();
    if raw.contains('"') {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "路径包含双引号，无法安全传递给资源管理器",
        ));
    }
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
pub(crate) async fn open_target<R: Runtime>(app: AppHandle<R>, req: LaunchRequest) -> LaunchResult {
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
pub(crate) async fn probe_target(req: LaunchRequest) -> LaunchResult {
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn expand_empty_variable_is_preserved() {
        // 连续的 %% 不是合法变量引用，应原样保留而不是被吃掉
        assert_eq!(expand("C:\\a%%b"), "C:\\a%%b");
        assert_eq!(expand("%%\\x"), "%%\\x");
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

    #[test]
    fn open_explorer_rejects_path_with_quote() {
        // 含引号的路径无法用引号包裹安全表达，原样拼接会截断 explorer 命令行
        let err = open_explorer(Path::new("C:\\a\"b"), true).expect_err("含双引号应被拒绝");
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
    }

    #[test]
    fn launch_args_reject_control_characters() {
        let base = LaunchRequest {
            kind: TargetKind::App,
            target: "a.exe".into(),
            args: vec![],
            work_dir: None,
        };
        // 换行 / 制表符会污染日志（一条记录被拆成多行），也可能在命令行
        // 拼接时产生歧义，必须在启动入口拦下
        for bad in ["a\nb", "a\r\nb", "a\tb", "a\0b"] {
            let req = LaunchRequest {
                args: vec![bad.into()],
                ..base.clone()
            };
            assert!(
                validate_launch_args(&req).is_some(),
                "含控制字符的参数应被拒绝：{bad:?}"
            );
        }
        // 普通参数不受影响
        let ok = LaunchRequest {
            args: vec!["--profile".into(), "默认 值".into()],
            ..base
        };
        assert!(validate_launch_args(&ok).is_none());
    }
}
