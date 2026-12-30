/**
 * 窗口关闭守卫：统一处理「关闭窗口前先把配置落盘」。
 *
 * 此前只有自绘标题栏的关闭按钮会调用 flushPendingSave；Alt+F4、
 * 任务栏「关闭窗口」、系统关机都属于系统级 CloseRequested，直接跳过
 * 前端保存逻辑——防抖窗口（400ms）内的改动只存在于 localStorage 热备份，
 * 依赖下次启动的「较新缓存回写」补救，路径脆弱（卸载/清缓存即丢）。
 *
 * 现在所有关闭入口（标题栏按钮走 requestCloseWindow → win.close()，
 * Alt+F4 等系统请求）都经由 onCloseRequested 监听统一处理：
 *   1. 先 preventDefault 接管（Rust 侧在存在 JS 监听时会自动阻止默认关闭）；
 *   2. await flushPendingSave()；
 *   3. 保存失败则弹确认框，用户取消 → 重置状态，窗口保持打开；
 *   4. 确认关闭 → 显式 destroy()（需 core:window:allow-destroy 能力）。
 *
 * 幂等安装：多次调用 ensureCloseGuard 只会注册一次监听。
 * 另提供非 Tauri 环境（守卫安装失败）的兜底路径。
 */

import { getCurrentWindow } from "@tauri-apps/api/window";
import type { CloseRequestedEvent } from "@tauri-apps/api/window";
import { useConfigStore } from "../store/configStore";
import { confirmDialog } from "../components/ConfirmDialog";

/** 守卫安装结果缓存：null 表示尚未尝试；Promise 解析为是否安装成功 */
let guardPromise: Promise<boolean> | null = null;

/** 是否正在执行关闭流程（防止 flush/确认期间重复触发） */
let closing = false;

async function handleCloseRequest(
  win: ReturnType<typeof getCurrentWindow>,
  event: CloseRequestedEvent,
): Promise<void> {
  // 必须先接管：默认行为下 Tauri 会在 handler 返回后直接 destroy，
  // 异步 flush 的结果就没人等了。之后由我们显式 destroy。
  event.preventDefault();
  if (closing) return;
  closing = true;
  let destroyed = false;
  try {
    let failed: boolean;
    try {
      failed = !(await useConfigStore.getState().flushPendingSave());
    } catch {
      failed = true;
    }
    if (failed) {
      const proceed = await confirmDialog(
        "配置尚未保存成功",
        "关闭后本次修改可能丢失。是否仍要关闭？",
      );
      if (!proceed) return;
    }
    await win.destroy();
    destroyed = true;
  } catch (e) {
    // 关键：confirmDialog 或 destroy 抛异常时若不复位 closing，后续所有关闭
    // 请求都会在开头的 `if (closing) return` 被静默吞掉，窗口将关不掉。
    console.warn("[closeGuard] 关闭流程异常，已复位关闭状态：", e);
    throw e;
  } finally {
    // destroy 成功时窗口销毁、模块随之卸载，保持 closing=true 即可；
    // 其余路径（用户取消 / 异常）必须复位，允许再次发起关闭。
    if (!destroyed) closing = false;
  }
}

/** 幂等安装关闭守卫，返回是否安装成功。 */
export function ensureCloseGuard(): Promise<boolean> {
  if (!guardPromise) {
    guardPromise = (async () => {
      try {
        const win = getCurrentWindow();
        await win.onCloseRequested((event) => handleCloseRequest(win, event));
        return true;
      } catch (e) {
        console.warn("[closeGuard] 关闭守卫安装失败，退回标题栏兜底路径：", e);
        guardPromise = null;
        return false;
      }
    })();
  }
  return guardPromise;
}

/**
 * 程序化关闭窗口（标题栏关闭按钮使用）。走与系统关闭相同的守卫路径；
 * 若守卫不可用（极端环境），退回本地 flush + 确认 + close 的兜底逻辑。
 */
export async function requestCloseWindow(): Promise<void> {
  const installed = await ensureCloseGuard();
  const win = getCurrentWindow();
  if (installed) {
    // close() 会触发 CloseRequested → 守卫执行 flush/确认/destroy
    await win.close();
    return;
  }
  let failed: boolean;
  try {
    failed = !(await useConfigStore.getState().flushPendingSave());
  } catch {
    failed = true;
  }
  if (failed) {
    const proceed = await confirmDialog(
      "配置尚未保存成功",
      "关闭后本次修改可能丢失。是否仍要关闭？",
    );
    if (!proceed) return;
  }
  await win.close();
}

/** 仅供测试：重置模块级状态。 */
export function __resetCloseGuardForTests(): void {
  guardPromise = null;
  closing = false;
}
