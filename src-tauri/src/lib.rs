//! 快捷管家后端入口。
//!
//! 模块划分：
//! - [`launch`]      启动/探测目标（open_target / probe_target）
//! - [`config_io`]   配置读写、备份轮转、原子写入、导入导出路径校验
//! - [`updater`]     应用内更新检查（GitHub API 资产端点）
//! - [`autostart`]   开机自启动（HKCU Run 项）
//! - [`window_state`] 窗口几何持久化
//! - [`logging`]     panic 钩子、前端错误转发、日志目录

mod autostart;
mod config_io;
mod launch;
mod logging;
mod updater;
mod window_state;

pub use launch::{LaunchRequest, LaunchResult, TargetKind};

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind as LogTargetKind, TimezoneStrategy};

use config_io::{app_data_dir, cleanup_stale_temp_files};
use launch::{err, ok, open_explorer};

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

pub fn run() {
    // 恐慌钩子必须在任何可能 panic 的代码之前安装。日志器由 tauri-plugin-log
    // 在 setup 中初始化；钩子在此处仅依赖 log 宏（无日志器时是空操作），
    // 所以顺序无碍，但为保证 panic 文件一定写出，把它放在最前。
    logging::install_panic_hook();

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
        // 单实例必须最先注册：第二个进程启动时会把已有口带到前台后立刻退出，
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
            let restored = window_state::load_window_state(app.handle());
            if let Some(state) = restored {
                if let Some(win) = app.get_webview_window("main") {
                    let width = state.width.clamp(
                        window_state::MIN_WINDOW_W as u32,
                        window_state::MAX_WINDOW_DIM as u32,
                    ) as i32;
                    let height = state.height.clamp(
                        window_state::MIN_WINDOW_H as u32,
                        window_state::MAX_WINDOW_DIM as u32,
                    ) as i32;
                    // 只要窗口与任一显示器有足够的可见交集，就认为坐标有效
                    let on_screen = app
                        .available_monitors()
                        .map(|monitors| {
                            let screens: Vec<window_state::Rect> = monitors
                                .iter()
                                .map(|m| {
                                    let p = m.position();
                                    let s = m.size();
                                    window_state::Rect {
                                        x: p.x,
                                        y: p.y,
                                        width: s.width as i32,
                                        height: s.height as i32,
                                    }
                                })
                                .collect();
                            window_state::is_on_any_screen(state, &screens)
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
                    if let Ok(mut guard) = window_state::RESTORE_GEOMETRY.lock() {
                        *guard = Some(window_state::WindowState {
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
                if let Some(state) = window_state::capture_window_state(&win) {
                    if let Ok(mut guard) = window_state::RESTORE_GEOMETRY.lock() {
                        *guard = Some(window_state::WindowState {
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
                        if let Some(state) = window_state::capture_window_state(&win) {
                            if !state.maximized {
                                if let Ok(mut guard) = window_state::RESTORE_GEOMETRY.lock() {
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
                        if let Some(mut state) = window_state::capture_window_state(&win) {
                            if state.maximized {
                                if let Ok(guard) = window_state::RESTORE_GEOMETRY.lock() {
                                    if let Some(restore) = *guard {
                                        state = window_state::WindowState {
                                            maximized: true,
                                            ..restore
                                        };
                                    }
                                }
                            }
                            window_state::persist_window_state_if_changed(&app, state);
                        }
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            launch::open_target,
            launch::probe_target,
            config_io::load_config,
            config_io::load_config_backup,
            config_io::save_config,
            config_io::write_text_to,
            config_io::read_text_from,
            autostart::get_autostart,
            autostart::set_autostart,
            open_app_folder,
            updater::check_update_native,
            logging::log_frontend_error,
            logging::open_log_dir,
            show_main_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // 进程退出前确保窗口几何落盘（与 CloseRequested 互为双保险）
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                if let Some(win) = app.get_webview_window("main") {
                    if let Some(mut state) = window_state::capture_window_state(&win) {
                        if state.maximized {
                            if let Ok(guard) = window_state::RESTORE_GEOMETRY.lock() {
                                if let Some(restore) = *guard {
                                    state = window_state::WindowState {
                                        maximized: true,
                                        ..restore
                                    };
                                }
                            }
                        }
                        window_state::persist_window_state_if_changed(app, state);
                    }
                }
            }
        });
}
