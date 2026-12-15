/**
 * 更新检查与安装：优先走 tauri-plugin-updater 的签名校验 + 应用内安装；
 * 若 updater 不可用（如开发环境未配置、或清单缺失），回退到
 * 「查询 GitHub Releases 版本号 → 打开浏览器手动下载」。
 *
 * 版本号在构建时由 Vite 注入；updater 配置（pubkey / endpoints）见 tauri.conf.json。
 */

import { check, type Update } from "@tauri-apps/plugin-updater";

/** 仓库坐标与版本来源。版本号在构建时由 Vite 注入。 */
const REPO = "YUAN207520/quick-butler";
/**
 * 用列表接口而非 /releases/latest：后者在仓库由 private 转 public 后
 * 可能长期返回 404（索引未重建），列表接口则稳定可用。
 * 只取第一页前几条，取第一个非 draft / 非 prerelease 的版本。
 */
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=5`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;

/** 当前应用版本（来自 package.json，见 vite.config.ts 的 define） */
export const CURRENT_VERSION: string = __APP_VERSION__;

export interface UpdateInfo {
  /** 是否有更新可用 */
  available: boolean;
  /** 远端最新版本（去掉 v 前缀） */
  latest: string;
  /** 当前版本 */
  current: string;
  /** Release 页面地址，供手动下载 */
  url: string;
  /** true 表示原生 updater 已就绪，可应用内下载安装 */
  installable: boolean;
}

/** 最近一次原生检查拿到的句柄：下载与安装都要复用它 */
let pendingUpdate: Update | null = null;

/** 解析 "v1.2.3" / "1.2.3" → [1, 2, 3]；无法解析的段按 0 处理 */
function parseVersion(v: string): number[] {
  return v
    .trim()
    .replace(/^v/i, "")
    .split(".")
    .map((s) => {
      const n = Number.parseInt(s, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/**
 * 语义化版本比较：remote 比 local 新则返回 true。
 * 只比较主.次.修订三段，忽略预发布标签（本项目的版本号不使用预发布）。
 */
export function isNewer(remote: string, local: string): boolean {
  const r = parseVersion(remote);
  const l = parseVersion(local);
  const len = Math.max(r.length, l.length);
  for (let i = 0; i < len; i += 1) {
    const rv = r[i] ?? 0;
    const lv = l[i] ?? 0;
    if (rv > lv) return true;
    if (rv < lv) return false;
  }
  return false;
}

/**
 * 检查更新。优先使用 updater 插件（返回可下载安装的 Update 句柄）；
 * 插件不可用或清单缺失时回退到 GitHub Releases 版本比对。
 * 网络异常、超时一律返回 null（静默失败），不打扰用户。
 */
export async function checkForUpdate(timeoutMs = 8000): Promise<UpdateInfo | null> {
  // 每次检查都释放上一轮句柄，避免句柄与临时文件堆积
  await disposeNativeUpdate();
  const native = await checkNativeUpdate(timeoutMs);
  if (native.ok) {
    if (!native.update) {
      // 原生通道可用且确认已是最新，无需再做一次多余的远程查询
      return {
        available: false,
        latest: CURRENT_VERSION,
        current: CURRENT_VERSION,
        url: RELEASES_PAGE,
        installable: true,
      };
    }
    pendingUpdate = native.update;
    return {
      available: true,
      latest: native.update.version,
      current: CURRENT_VERSION,
      url: RELEASES_PAGE,
      installable: true,
    };
  }
  // 原生通道不可用（开发环境 / 清单缺失 / 网络异常）→ 回退纯版本比对
  const remote = await checkRemoteVersion(timeoutMs);
  return remote ? { ...remote, installable: false } : null;
}

/** 下载进度回调：received 为已下载字节，total 为总字节（可能为 0） */
export type DownloadProgress = (received: number, total: number) => void;

/**
 * 通过 updater 插件检查。
 * ok=false 表示插件不可用或超时（应回退远程比对）；ok=true 时 update 为 null 即已是最新。
 */
async function checkNativeUpdate(
  timeoutMs: number,
): Promise<{ ok: boolean; update: Update | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const pending = check();
    const result = await Promise.race([pending, timeout]);
    if (result === "timeout") {
      // check() 本身无法取消：超时后它仍会跑完。若它随后成功返回一个 Update，
      // 该句柄已被丢弃、没人会 close，插件侧资源会一直占着。
      // 只在超时分支挂回收——正常返回时句柄交给调用方使用。
      void pending.then((u) => u?.close?.().catch(() => {})).catch(() => {});
      return { ok: false, update: null };
    }
    return { ok: true, update: result ?? null };
  } catch {
    // 开发环境没装插件、清单 404、网络失败都会抛错 → 统一视为不可用
    return { ok: false, update: null };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 纯前端回退路径：查询 GitHub Releases 版本号并与当前版本比对 */
async function checkRemoteVersion(timeoutMs: number): Promise<UpdateInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      draft?: boolean;
      prerelease?: boolean;
    }[];
    const rel = Array.isArray(data) ? data.find((r) => !r.draft && !r.prerelease) : undefined;
    const tag = rel?.tag_name;
    if (!tag) return null;
    const latest = tag.replace(/^v/i, "");
    return {
      available: isNewer(latest, CURRENT_VERSION),
      latest,
      current: CURRENT_VERSION,
      url: rel?.html_url || RELEASES_PAGE,
      installable: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 下载并安装更新。
 * Windows 上插件会在安装器成功启动后自行退出当前应用，并在安装完成后重启，
 * 因此本函数不会正常返回——调用方只需处理下载阶段的进度与错误。
 */
export async function downloadAndInstall(onProgress: DownloadProgress): Promise<void> {
  const update = pendingUpdate;
  if (!update) throw new Error("没有可用的更新，请重新检查");
  let received = 0;
  let total = 0;
  await update.downloadAndInstall(
    (event) => {
      switch (event.event) {
        case "Started":
          total = event.data.contentLength ?? 0;
          onProgress(0, total);
          break;
        case "Progress":
          received += event.data.chunkLength;
          onProgress(received, total);
          break;
        case "Finished":
          onProgress(total, total);
          break;
      }
    },
    // 安装完成后由安装器拉起新版本，避免出现「装完却没有界面」的空窗
    { restartAfterInstall: true },
  );
  // 安装完成后句柄失效，避免再次 close 抛错
  pendingUpdate = null;
}

/** 释放最近一次检查拿到的原生 Update 句柄（含已下载的临时文件） */
export async function disposeNativeUpdate(): Promise<void> {
  const pending = pendingUpdate;
  pendingUpdate = null;
  if (!pending) return;
  try {
    await pending.close();
  } catch {
    // 句柄已失效时忽略：不影响用户继续使用
  }
}

/** Releases 页面地址，供「开源说明」等场景直接打开 */
export const releasesPageUrl = RELEASES_PAGE;

/** 仓库主页地址 */
export const repoUrl = `https://github.com/${REPO}`;
