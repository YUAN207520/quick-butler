//! 配置读写：shortcuts.json 的加载 / 保存 / last-known-good 备份轮转、
//! 原子写入与遗留临时文件清扫，以及导入导出路径的合法性校验。

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager, Runtime};

/// 配置文件内容上限。正常配置（数十个按钮）远小于此值；
/// 设上限是为了避免异常或恶意 payload 让阻塞线程池分配超大缓冲区。
/// 4MB 足以容纳上万按钮，不会误伤正常使用。
const MAX_CONFIG_BYTES: usize = 4 * 1024 * 1024;

/// 校验待写入的配置内容大小，返回可读错误信息。
pub(crate) fn validate_content_size(content: &str) -> Option<String> {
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
pub(crate) fn read_capped_text(path: &Path) -> Result<String, String> {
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

/// 配置目录（不存在时创建）。配置与窗口状态都落在同一目录下。
pub(crate) fn app_data_dir(app: &AppHandle<impl Runtime>) -> Result<PathBuf, String> {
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
pub(crate) async fn load_config<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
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
pub(crate) async fn load_config_backup<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<String>, String> {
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
pub(crate) fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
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
pub(crate) fn cleanup_stale_temp_files(dir: &Path, not_after: std::time::SystemTime) {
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
pub(crate) async fn save_config<R: Runtime>(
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
pub(crate) async fn write_text_to(path: String, content: String) -> Result<(), String> {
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
pub(crate) async fn read_text_from(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = validated_config_path(&path)?;
        // 与写入侧、启动加载共用同一上限：用户误选超大文件时直接拒绝，
        // 避免一次读入数百 MB 文本再交给 JSON.parse 卡死 WebView
        read_capped_text(&target)
    })
    .await
    .map_err(|e| format!("读取任务异常：{e}"))?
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
}
