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
 *
 * 只比较主.次.修订三段。远端出现预发布标签（如 1.0.4-rc1）一律不提示：
 * 本项目只发布正式版，预发布包不应推给普通用户；若不特殊处理，
 * "1.0.4-rc1" 会被解析成 [1,0,4] 而被当成正式更新。
 */
export function isNewer(remote: string, local: string): boolean {
  const cleaned = remote.trim().replace(/^v/i, "");
  // 去掉构建元数据（+xxx）后再判断预发布后缀
  if (cleaned.split("+")[0]!.includes("-")) return false;
  const r = parseVersion(cleaned);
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
  if (custom.kind !== "unavailable") {
    // 自定义通道已经给出结论，不必再等插件通道——它在部分网络下要等
    // 约 21 秒的 SYN 重传。该通道稍后成功返回的句柄无人接收，
    // 必须主动 close，否则每检查一次就漏一个资源表条目。
    discardUpdate(pluginPromise);
    if (custom.kind === "latest") {
      return {
        available: false,
        latest: custom.version,
        current: CURRENT_VERSION,
        url: RELEASES_PAGE,
        installable: true,
      };
    }
    adoptUpdate(custom.update);
    return {
      available: true,
      latest: custom.update.version,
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
    adoptUpdate(native.update);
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
 * 尽力释放一个句柄，不等待结果。
 *
 * close() 没有超时保证，异常时可能永不 settle。调用方都是「顺手清理」，
 * 不该被它拖住，所以这里不 await，只挂回收。
 */
function closeQuietly(u: Update): void {
  try {
    void Promise.resolve(u.close()).catch(() => {});
  } catch {
    // 同步抛错也忽略
  }
}

/** 丢弃一条通道的结果：句柄没人接收时必须 close，否则插件侧资源一直占着 */
function discardUpdate(pending: Promise<{ update: Update | null }>): void {
  void pending
    .then((r) => {
      if (r.update) closeQuietly(r.update);
    })
    .catch(() => {
      // 句柄取用失败时无事可做，静默即可
    });
}

/**
 * 接管一个句柄作为当前待用更新。
 *
 * 「关于」对话框打开时会自动检查，用户也可能同时点「检查更新」，
 * 两次检查各自拿到一个句柄，后返回的直接覆盖 pendingUpdate 会让前一个
 * 永远无人释放。长期反复操作会持续漏资源表条目，所以覆盖时必须先关旧的。
 * 正在安装的那个句柄例外：那些字节安装器还要用。
 */
function adoptUpdate(next: Update): void {
  const prev = pendingUpdate;
  pendingUpdate = next;
  if (!prev || prev === next) return;
  if (installPhaseStarted && prev === installingUpdate) return;
  closeQuietly(prev);
}

/**
 * 自定义通道的结论。区分「已是最新」和「用不了」很重要：
 * 前者说明通道确实工作了，不必再等慢速的插件通道；后者才需要回退。
 */
type CustomCheckResult =
  | { kind: "update"; update: Update }
  | { kind: "latest"; version: string }
  | { kind: "unavailable" };

/**
 * 自定义原生检查：清单与安装包都从 api.github.com 取。
 *
 * 清单 `latest.json` 在发布时生成、只存在于 github.com，而该域名在部分
 * 网络下会被解析到响应极慢的 IP（实测单次 SYN 重传约 21 秒）。这里改走
 * releases 列表拿资产 id，再让 Rust 侧用 5 秒连接超时取清单、构造句柄。
 *
 * 失败（开发环境无此命令、无正式版本、GitHub 限流）返回 unavailable，
 * 由上层回退到插件通道。
 */
async function checkCustomNativeUpdate(): Promise<CustomCheckResult> {
  try {
    const rel = await fetchLatestRelease(10000);
    if (!rel?.tag_name) return { kind: "unavailable" };
    const version = rel.tag_name.replace(/^v/i, "");
    if (!isNewer(version, CURRENT_VERSION)) return { kind: "latest", version };

    const manifest = rel.assets?.find((a) => a.name === "latest.json");
    const installer = rel.assets?.find((a) => /-setup\.exe$/.test(a.name));
    if (!manifest || !installer) return { kind: "unavailable" };

    // Rust 命令会把 Update 句柄注册进资源表，返回元数据；据此还原实例。
    // 与插件 check() 的返回结构一致，因此下游调用无需区分来源。
    const meta = await invoke<UpdateMeta | null>("check_update_native", {
      manifestAssetId: manifest.id,
      installerAssetId: installer.id,
    });
    return meta ? { kind: "update", update: new Update(meta) } : { kind: "latest", version };
  } catch (e) {
    console.warn("[update] 自定义更新通道不可用：", e);
    return { kind: "unavailable" };
  }
}

/** GitHub releases 列表接口返回的字段子集 */
interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; id: number }[];
}

/**
 * releases 列表的共享缓存。
 *
 * 一次「关于」检查里，自定义通道、回退比对和后台探测都会看这份列表；
 * 每次都单独请求会让单次检查吃掉 3 个 API 配额（未认证限额只有
 * 每小时 60 次/IP）。这里用一次请求覆盖整个检查窗口。
 *
 * 同时缓存「进行中的请求」而不是只缓存结果：三条通道是并行发起的，
 * 若只缓存已完成的结果，它们仍会各自发请求。
 */
const RELEASE_CACHE_TTL_MS = 60_000;
let releaseCache: { at: number; release: GitHubRelease | null } | null = null;
let releaseInFlight: Promise<GitHubRelease | null> | null = null;

/** 取最新正式版本的列表项（带 60 秒缓存与并发去重） */
async function fetchLatestRelease(timeoutMs: number): Promise<GitHubRelease | null> {
  if (releaseCache && Date.now() - releaseCache.at < RELEASE_CACHE_TTL_MS) {
    return releaseCache.release;
  }
  if (releaseInFlight) return releaseInFlight;

  const promise = (async () => {
    try {
      const res = await fetch(RELEASES_API, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as GitHubRelease[];
      const rel = Array.isArray(data) ? data.find((r) => !r.draft && !r.prerelease) : undefined;
      const release = rel ?? null;
      // 只缓存成功结果：失败（断网、限流）应让下一次检查重新尝试
      if (release) releaseCache = { at: Date.now(), release };
      return release;
    } catch {
      return null;
    }
  })();
  releaseInFlight = promise;
  // 仅当仍指向本次请求时才清空：若期间已有新请求覆盖，清掉会把
  // 后来者的去重引用抹掉，导致第三个调用方重复发起请求。
  // IIFE 内部吞掉了所有异常，这里不会产生 unhandled rejection。
  void promise.finally(() => {
    if (releaseInFlight === promise) releaseInFlight = null;
  });
  return promise;
}

/** 清空 releases 缓存。测试用；正常运行时无需调用。 */
export function clearReleaseCache(): void {
  releaseCache = null;
  releaseInFlight = null;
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
  const rel = await fetchLatestRelease(timeoutMs);
  if (!rel?.tag_name) return null;
  const latest = rel.tag_name.replace(/^v/i, "");
  return {
    available: isNewer(latest, CURRENT_VERSION),
    latest,
    current: CURRENT_VERSION,
    url: rel.html_url || RELEASES_PAGE,
    installable: false,
  };
}

/**
 * 安装阶段是否已开始。
 *
 * 插件的 close() 会连同后端已下载的字节一起释放。下载阶段关闭是用户
 * 主动中断、符合预期；但下载完成、安装器正在被拉起时再 close，那些
 * 字节正是安装器要用的，会把在途安装弄断。用这个标记把两种时机分开。
 */
let installPhaseStarted = false;

/**
 * 已进入安装阶段的那个句柄本身。
 *
 * 只靠 installPhaseStarted 这个布尔量不够：若安装阶段的 promise 既不
 * resolve 也不 reject（异常环境），标记会永久为真，此后每次检查拿到的
 * 新句柄都会因这道闸门而无法释放，一次漏一个。改成按「是不是同一个句柄」
 * 判断后，新句柄总能正常释放，泄漏被限制在最多那一个在途句柄上。
 */
let installingUpdate: Update | null = null;

/**
 * 下载并安装更新。
 * Windows 上插件会在安装器成功启动后自行退出当前应用，安装完成后
 * 不会自动重启——本函数因此不会正常返回，调用方只需处理下载阶段的
 * 进度与错误；安装结束后由用户自行打开应用。
 */
export async function downloadAndInstall(onProgress: DownloadProgress): Promise<void> {
  const update = pendingUpdate;
  if (!update) throw new Error("没有可用的更新，请重新检查");
  installPhaseStarted = false;
  installingUpdate = null;
  let received = 0;
  let total = 0;
  try {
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
            // 下载收尾即进入安装阶段：此后不能再释放后端已下载的字节
            installPhaseStarted = true;
            installingUpdate = update;
            onProgress(total, total);
            break;
        }
      },
      {
        // 安装完成后不自动拉起新版本：由用户自行打开应用。
        // 安装器同样移除了完成页的「运行」选项，两条路径都不主动启动应用。
        restartAfterInstall: false,
        // Rust 侧构造的句柄不带总超时（插件固定为 None），下载 2MB 安装包
        // 若卡在停滞连接上会一直转圈；5 分钟足够慢网，也能兜住死连接。
        timeout: 300_000,
      },
    );
    // 能走到这里说明安装器没有接管进程（正常情况下 Windows 上
    // 插件拉起安装器后进程就退出了）。句柄已失效，安装阶段也随之结束：
    // 不重置的话，后续每次 dispose 都会被这段标记拦住，句柄再也回收不了。
    pendingUpdate = null;
    installPhaseStarted = false;
    installingUpdate = null;
  } catch (e) {
    // 安装失败后可以正常释放句柄，也要让后续检查重新可用
    installPhaseStarted = false;
    installingUpdate = null;
    throw e;
  }
}

/** 释放最近一次检查拿到的原生 Update 句柄（含已下载的临时文件） */
export async function disposeNativeUpdate(): Promise<void> {
  const pending = pendingUpdate;
  pendingUpdate = null;
  if (!pending) return;
  // 只放过「正在被安装器使用的那个句柄」；其余句柄一律释放。
  // 用身份比对而非全局布尔量，避免异常环境下把后续所有句柄都锁死。
  if (installPhaseStarted && pending === installingUpdate) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // close() 本身没有超时保证：若插件侧异常导致它永不 settle，
    // 直接 await 会让下一次更新检查永久卡在「正在检查」。
    // 超时后不再等待，句柄状态交给插件自己做最终回收。
    await Promise.race([
      pending.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5000);
      }),
    ]);
  } catch {
    // 句柄已失效时忽略：不影响用户继续使用
  } finally {
    // 正常路径下 close 很快返回，这里的定时器必须清掉，
    // 否则频繁检查会积下一批无人清理的 5 秒计时器
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 再试一次原生通道，只为拿到可安装的句柄。
 *
 * 回退路径（GitHub API 版本比对）能确认有新版本，却拿不到 Update 句柄，
 * 界面上只能提供外链下载。网络抖动导致的失败往往下一次就成功，
 * 让用户点一下重试比重新打开对话框更直接。
 *
 * 复用完整的检查流程而不是只试插件通道：自定义通道走 api.github.com，
 * 比插件通道的 github.com 快一个数量级，重试时更该先试它。
 */
export async function retryNativeUpdate(timeoutMs = 25000): Promise<boolean> {
  const info = await checkForUpdate(timeoutMs);
  // 必须同时满足「有更新」和「拿到了句柄」：原生通道确认已是最新时
  // installable 也是 true，但 pendingUpdate 为 null，交给下载会直接抛错。
  return info?.available === true && info.installable && pendingUpdate !== null;
}

/** Releases 页面地址，供「开源说明」等场景直接打开 */
export const releasesPageUrl = RELEASES_PAGE;

/** 仓库主页地址 */
export const repoUrl = `https://github.com/${REPO}`;

/** 上次后台检查的记录。localStorage 读写失败时退化为仅本会话有效。 */
const LAST_CHECK_KEY = "quick-butler.update.lastCheck";

/** 后台检查间隔：24 小时 */
export const BACKGROUND_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * 检查失败后的冷却：30 分钟。
 *
 * 失败（断网、被限流）不能按 24 小时算：GitHub 限额是按小时滚动的，
 * 半小时后大概率已经恢复。若仍记为「今天查过了」，同一出口 IP 下的人
 * 会在次日同一时段再次撞上尖峰，永远看不到更新提示。
 */
export const FAILED_CHECK_RETRY_MS = 30 * 60 * 1000;

/** 首次检查的基础延迟：先把界面渲染完，不与启动时的配置加载抢带宽 */
const FIRST_CHECK_BASE_DELAY_MS = 3000;

/** 首次检查的抖动窗口：0~10 分钟 */
const FIRST_CHECK_JITTER_MS = 10 * 60 * 1000;

/**
 * 首次后台检查的延迟。
 *
 * 抖动是为了错开多台机器同时开机的请求：API 限额按来源 IP 计，
 * 同一出口 IP 下几十台机器会在开机瞬间制造远超限额的尖峰。
 */
export function firstCheckDelayMs(random: () => number = Math.random): number {
  return FIRST_CHECK_BASE_DELAY_MS + Math.floor(random() * FIRST_CHECK_JITTER_MS);
}

/** 一次后台检查的记录 */
export interface CheckRecord {
  /** 检查时间（毫秒时间戳） */
  at: number;
  /** 是否拿到了服务端响应；false 表示失败，按较短冷却重试 */
  ok: boolean;
}

/** 轻量探测的结果 */
export interface ProbeOutcome {
  /** 是否拿到了服务端响应；false 表示断网、限流或响应不可解析 */
  reached: boolean;
  /** 有新版本时为版本号（不带 v 前缀），其余情况为 null */
  latest: string | null;
}

/**
 * 轻量版本探测：只回答「有没有新版本」，不建立安装句柄。
 *
 * 为什么不复用 checkForUpdate：它会把 Update 句柄放进 pendingUpdate，
 * 而后台检查与「关于」对话框的检查会互相 close 对方的句柄。这里只查版本号，
 * 用户真要更新时再由对话框走完整通道。
 *
 * 用 reached 区分「没查到新版本」和「没查成」：前者应等一整天，
 * 后者只该冷却一会儿就重试。
 */
export async function probeForUpdate(timeoutMs = 15000): Promise<ProbeOutcome> {
  const rel = await fetchLatestRelease(timeoutMs);
  if (!rel?.tag_name) return { reached: false, latest: null };
  const latest = rel.tag_name.replace(/^v/i, "");
  return { reached: true, latest: isNewer(latest, CURRENT_VERSION) ? latest : null };
}

/** 读取上次检查记录；损坏或不可用时返回 null（视为从未检查） */
export function readLastCheck(): CheckRecord | null {
  try {
    const raw = localStorage.getItem(LAST_CHECK_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    // 旧版本只写入纯时间戳；JSON.parse 数字也落到这条分支
    if (typeof parsed === "number") {
      return Number.isFinite(parsed) && parsed > 0 ? { at: parsed, ok: true } : null;
    }
    if (parsed && typeof parsed === "object") {
      const { at, ok } = parsed as Partial<CheckRecord>;
      if (typeof at === "number" && Number.isFinite(at) && at > 0 && typeof ok === "boolean") {
        return { at, ok };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 记录本次检查（写失败不影响功能） */
export function writeLastCheck(record: CheckRecord): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, JSON.stringify(record));
  } catch {
    // 隐私模式或存储已满：退化为仅本会话有效
  }
}

/** 距离下次可检查还剩多少毫秒；<= 0 表示现在就该检查 */
export function msUntilNextCheck(last: CheckRecord | null, now = Date.now()): number {
  if (!last) return 0;
  const interval = last.ok ? BACKGROUND_CHECK_INTERVAL_MS : FAILED_CHECK_RETRY_MS;
  return last.at + interval - now;
}
