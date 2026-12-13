import { invoke } from "@tauri-apps/api/core";
import type { TargetKind } from "../types/config";

export interface LaunchResult {
  ok: boolean;
  message: string;
}

export interface LaunchRequest {
  kind: TargetKind;
  target: string;
  args?: string[];
  workDir?: string;
}

/** 调用 Rust 后端启动目标（网页 / 目录 / 文件 / 应用）。 */
export async function launchTarget(req: LaunchRequest): Promise<LaunchResult> {
  try {
    return await invoke<LaunchResult>("open_target", { req });
  } catch (e) {
    // IPC 层异常（命令缺失、序列化失败等）
    return { ok: false, message: `调用后端失败：${String(e)}` };
  }
}

/** 仅校验目标有效性，不启动。 */
export async function probeTarget(req: LaunchRequest): Promise<LaunchResult> {
  try {
    return await invoke<LaunchResult>("probe_target", { req });
  } catch (e) {
    return { ok: false, message: `校验失败：${String(e)}` };
  }
}

/** 查询是否已开启开机自启动。 */
export async function getAutostart(): Promise<boolean> {
  try {
    return await invoke<boolean>("get_autostart");
  } catch {
    return false;
  }
}

/** 设置或取消开机自启动。 */
export async function setAutostart(enabled: boolean): Promise<LaunchResult> {
  try {
    return await invoke<LaunchResult>("set_autostart", { enabled });
  } catch (e) {
    return { ok: false, message: `设置失败：${String(e)}` };
  }
}

/** 在资源管理器中打开程序所在文件夹。 */
export async function openAppFolder(): Promise<LaunchResult> {
  try {
    return await invoke<LaunchResult>("open_app_folder");
  } catch (e) {
    return { ok: false, message: `打开失败：${String(e)}` };
  }
}

/** 首帧渲染完成后显示主窗口（启动时窗口默认隐藏）。 */
export async function showMainWindow(): Promise<void> {
  try {
    await invoke("show_main_window");
  } catch {
    // 窗口已可见或命令不可用时忽略
  }
}
