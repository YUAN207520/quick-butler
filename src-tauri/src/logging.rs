//! 日志相关：panic 钩子、前端错误转发与日志目录打开。

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

use crate::launch::{err, ok, open_explorer, LaunchResult};

/// 安装 panic 钩子：把 panic 信息写入日志文件与崩溃文件，便于事后定位。
///
/// release 构建 `panic = "abort"`，panic 现场无法通过界面呈现；无控制台子系统下
/// 默认的 stderr 输出也丢失。这里同时：
/// 1. 通过 log::error! 写入滚动日志（需日志器已初始化，否则为 no-op）；
/// 2. 追加一份到 `%APPDATA%\com.ptv1.quickbutler\crash.log`，
///    日志器尚未初始化时（启动极早期）也能留下记录；
/// 3. 仍调用默认钩子，保留 debug 构建的控制台输出。
pub(crate) fn install_panic_hook() {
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
pub(crate) fn sanitize_log_line(message: &str) -> String {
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
pub(crate) fn log_frontend_error(message: String) {
    log::error!(target: "frontend", "{}", sanitize_log_line(&message));
}

/// 在文件管理器中打开应用日志目录（「关于」对话框的诊断入口）。
#[tauri::command]
pub(crate) async fn open_log_dir<R: Runtime>(app: AppHandle<R>) -> LaunchResult {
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

#[cfg(test)]
mod tests {
    use super::*;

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
