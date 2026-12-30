//! 窗口几何持久化：启动恢复、拖动/缩放缓存、关闭落盘，
//! 以及「保存的坐标已不在任何显示器内」时的回退判断。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Runtime};

use crate::config_io::{app_data_dir, atomic_write_text};

/// 最近一次「非最大化」时的窗口几何，仅存在内存中：
/// 关闭时若窗口已最大化，用它作为下次还原的目标尺寸。
pub(crate) static RESTORE_GEOMETRY: Mutex<Option<WindowState>> = Mutex::new(None);

/// 恢复窗口尺寸的合理上下限：过小会导致界面不可用，
/// 过大则可能是异常数据（如多屏拔插后的超宽分辨率）。
pub(crate) const MIN_WINDOW_W: i32 = 320;
pub(crate) const MIN_WINDOW_H: i32 = 240;
pub(crate) const MAX_WINDOW_DIM: i32 = 10000;
/// 判定「窗口仍在屏幕内」所需的最小可见交集，
/// 避免只露出一两像素的窗口被当成有效位置。
const MIN_VISIBLE_OVERLAP_W: i32 = 80;
const MIN_VISIBLE_OVERLAP_H: i32 = 40;

/// 保存的窗口几何信息（物理像素）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct WindowState {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) maximized: bool,
}

/// 矩形区域（物理像素），用于判断窗口是否仍落在某个显示器内。
#[derive(Debug, Clone, Copy)]
pub(crate) struct Rect {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: i32,
    pub(crate) height: i32,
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
pub(crate) fn is_on_any_screen(state: WindowState, screens: &[Rect]) -> bool {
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

pub(crate) fn load_window_state(app: &AppHandle<impl Runtime>) -> Option<WindowState> {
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
pub(crate) fn persist_window_state_if_changed(app: &AppHandle<impl Runtime>, state: WindowState) {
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
pub(crate) fn capture_window_state(
    win: &tauri::WebviewWindow<impl Runtime>,
) -> Option<WindowState> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
