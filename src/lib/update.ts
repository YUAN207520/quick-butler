/**
 * 更新检查与安装：优先走 tauri-plugin-updater 的签名校验 + 应用内安装；
 * 若 updater 不可用（如开发环境未配置、或清单缺失），回退到
 * 「查询 GitHub Releases 版本号 → 打开浏览器手动下载」。
 *
 * 版本号在构建时由 Vite 注入；updater 配置（pubkey / endpoints）见 tauri.conf.json。
 */

import { invoke } from "@tauri-apps/api/core";
import { check, Update } from "@tauri-apps/plugin-updater";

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
 * 检查更新。优先走自定义原生通道（api.github.com，稳定），其次插件自带
 * 的 `check()`（github.com，部分网络下握手很慢），最后回退纯版本比对。
 * 网络异常、超时一律返回 null（静默失败），不打扰用户。
 */
export async function checkForUpdate(timeoutMs = 25000): Promise<UpdateInfo | null> {
  // 每次检查都释放上一轮句柄，避免句柄与临时文件堆积
  await disposeNativeUpdate();
  // 三条通道并行发起：自定义通道与插件通道都可能因网络慢等上数秒，
  // 回退比对（通常几百毫秒）并行跑掉，前两者全失败时可直接用它的结果。
  const customPromise = checkCustomNativeUpdate();
  const pluginPromise = checkNativeUpdate(timeoutMs);
  const remotePromise = checkRemoteVersion(timeoutMs);

  const custom = await customPromise;
  if (custom) {
    pendingUpdate = custom;
    return {
      available: true,
      latest: custom.version,
      current: CURRENT_VERSION,
      url: RELEASES_PAGE,
      installable: true,
    };
  }

  const native = await pluginPromise;
  if (native.ok) {
    if (!native.update) {
      // 插件通道可用且确认已是最新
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
  // 原生通道不可用（开发环境 / 清单缺失 / 网络异常）→ 用回退比对结果
  const remote = await remotePromise;
  return remote ? { ...remote, installable: false } : null;
}

/**
 * 自定义原生检查：清单与安装包都从 api.github.com 取。
 *
 * 清单 `latest.json` 在发布时生成、只存在于 github.com，而该域名在部分
 * 网络下会被解析到响应极慢的 IP（实测单次 SYN 重传约 21 秒）。这里改走
 * releases 列表拿资产 id，再让 Rust 侧用 5 秒连接超时取清单、构造句柄。
 *
 * 失败（开发环境无此命令、无正式版本、GitHub 限流）一律返回 null，
 * 由上层回退到插件通道。
 */
async function checkCustomNativeUpdate(): Promise<Update | null> {
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const releases = (await res.json()) as GitHubRelease[];
    const rel = Array.isArray(releases)
      ? releases.find((r) => !r.draft && !r.prerelease)
      : undefined;
    if (!rel?.tag_name) return null;
    const version = rel.tag_name.replace(/^v/i, "");
    if (!isNewer(version, CURRENT_VERSION)) return null;

    const manifest = rel.assets?.find((a) => a.name === "latest.json");
    const installer = rel.assets?.find((a) => /-setup\.exe$/.test(a.name));
    if (!manifest || !installer) return null;

    // Rust 命令会把 Update 句柄注册进资源表，返回元数据；据此还原实例。
    // 与插件 check() 的返回结构一致，因此下游调用无需区分来源。
    const meta = await invoke<UpdateMeta | null>("check_update_native", {
      manifestAssetId: manifest.id,
      installerAssetId: installer.id,
    });
    return meta ? new Update(meta) : null;
  } catch (e) {
    console.warn("[update] 自定义更新通道不可用：", e);
    return null;
  }
}

/** GitHub releases 列表接口返回的字段子集 */
interface GitHubRelease {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; id: number }[];
}

/** 与插件 Update 构造参数一致，供自定义命令还原实例 */
interface UpdateMeta {
  rid: number;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawJson: Record<string, unknown>;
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
      console.warn(`[update] 原生更新检查超时（${timeoutMs}ms），回退到版本比对`);
      return { ok: false, update: null };
    }
    return { ok: true, update: result ?? null };
  } catch (e) {
    // 开发环境没装插件、清单 404、网络失败都会抛错 → 统一视为不可用。
    // 保留日志：静默失败时无法从用户侧判断到底卡在哪一步。
    console.warn("[update] 原生更新检查失败，回退到版本比对：", e);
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
    {
      // 安装完成后由安装器拉起新版本，避免出现「装完却没有界面」的空窗
      restartAfterInstall: true,
      // Rust 侧构造的句柄不带总超时（插件固定为 None），下载 2MB 安装包
      // 若卡在停滞连接上会一直转圈；5 分钟足够慢网，也能兜住死连接。
      timeout: 300_000,
    },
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

/**
 * 再试一次原生通道，只为拿到可安装的句柄。
 *
 * 回退路径（GitHub API 版本比对）能确认有新版本，却拿不到 Update 句柄，
 * 界面上只能提供外链下载。网络抖动导致的失败往往下一次就成功，
 * 让用户点一下重试比重新打开对话框更直接。
 */
export async function retryNativeUpdate(timeoutMs = 25000): Promise<boolean> {
  await disposeNativeUpdate();
  const native = await checkNativeUpdate(timeoutMs);
  if (!native.ok || !native.update) return false;
  pendingUpdate = native.update;
  return true;
}

/** Releases 页面地址，供「开源说明」等场景直接打开 */
export const releasesPageUrl = RELEASES_PAGE;

/** 仓库主页地址 */
export const repoUrl = `https://github.com/${REPO}`;
