//! 开机自启动：直接读写 HKCU Run 项（不依赖 reg.exe 的本地化输出文案）。

use crate::launch::{ok, LaunchResult};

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
pub(crate) async fn get_autostart() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| autostart_is_enabled_named(AUTOSTART_NAME))
        .await
        .map_err(|e| format!("查询任务异常：{e}"))?
}

/// 设置或取消开机自启动。开启时写入当前可执行文件路径。
#[tauri::command]
pub(crate) async fn set_autostart(enabled: bool) -> Result<LaunchResult, String> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
