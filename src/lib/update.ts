/**
 * 更新检查：查询 GitHub Releases 最新版本号，与当前版本比对。
 *
 * 为什么不用 tauri-plugin-updater：
 * 自动更新要求签名私钥、manifest 托管与安装包签名，本仓库当前为 private
 * 且安装包未做代码签名，无法端到端自动升级。这里只做「检查 + 提示 + 跳转」，
 * 由用户手动下载安装，既满足推送提醒，又不引入签名体系的复杂度。
 */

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
}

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
 * 检查更新。网络异常、超时、仓库不可达一律返回 null（静默失败），
 * 不打扰用户——「关于」对话框里可以选择手动重试。
 */
export async function checkForUpdate(timeoutMs = 8000): Promise<UpdateInfo | null> {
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
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Releases 页面地址，供「开源说明」等场景直接打开 */
export const releasesPageUrl = RELEASES_PAGE;

/** 仓库主页地址 */
export const repoUrl = `https://github.com/${REPO}`;
