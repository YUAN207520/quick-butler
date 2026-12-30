import { invoke } from "@tauri-apps/api/core";
import type { SingleKind } from "../types/config";

export interface LaunchResult {
  ok: boolean;
  message: string;
}

export interface LaunchRequest {
  // 必须是单目标类型：Rust 侧 TargetKind 没有 multi 变体，
  // 误传超级按钮只会在运行时得到一句「序列化失败」，在类型上拦住更好
  kind: SingleKind;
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

/**
 * 依次启动超级按钮的多个目标。
 * gapMs 为 0 时全部并发（保持原有行为）；大于 0 时按间隔错开，
 * 避免多个程序同时抢磁盘 IO 与应用启动资源。
 * 结果数组与传入顺序严格对应，便于调用方按索引汇报失败。
 */
export async function launchMultiTargets(
  requests: LaunchRequest[],
  gapMs: number,
): Promise<LaunchResult[]> {
  if (requests.length === 0) return [];
  if (gapMs <= 0) return Promise.all(requests.map((req) => launchTarget(req)));

  const results: LaunchResult[] = [];
  for (let i = 0; i < requests.length; i += 1) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
    results.push(await launchTarget(requests[i]!));
  }
  return results;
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

/** 把前端未捕获错误摘要写入后端日志文件（尽力而为，绝不抛出）。 */
export function logFrontendError(message: string): void {
  try {
    void invoke("log_frontend_error", { message }).catch(() => {});
  } catch {
    // 忽略
  }
}

/** 在资源管理器中打开应用日志目录（诊断入口）。 */
export async function openLogDir(): Promise<LaunchResult> {
  try {
    return await invoke<LaunchResult>("open_log_dir");
  } catch (e) {
    return { ok: false, message: `打开日志目录失败：${String(e)}` };
  }
}
