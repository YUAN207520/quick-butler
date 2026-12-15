import { invoke } from "@tauri-apps/api/core";
import { appConfigSchema, CONFIG_VERSION, DEFAULT_DESIGNER, type AppConfig } from "../types/config";
import { createDefaultConfig } from "./defaults";
import { normalizeConfig } from "./normalize";

const CACHE_KEY = "quick-butler:config-cache";

/** 单调递增时间戳：同一毫秒内的多次写入也能区分先后，避免「较新者」判断出错。 */
let lastStamp = 0;
function nextStamp(): number {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return lastStamp;
}

/** 带写入时间戳的缓存写入；savedAt 用于启动时判断磁盘与热备份哪份更新。 */
export function writeCacheRaw(config: AppConfig): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(config));
  } catch {
    // 缓存失败不影响主流程
  }
}

/**
 * 同步读取上一次保存的配置缓存（localStorage）。
 * 用于首帧直接渲染完整按钮网格，避免启动时先空白后突变的卡顿感。
 */
export function readConfigCache(): AppConfig | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = appConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 把配置写入本地缓存（热备份，每次变更立即调用）。 */
export function writeConfigCache(config: AppConfig): void {
  writeCacheRaw({ ...config, version: CONFIG_VERSION, savedAt: nextStamp() });
}

/**
 * 配置后处理管线：收敛非法数据 + 兼容旧署名。
 * 启动加载与文件导入共用，保证两条入口得到相同的最终形态。
 */
function postProcessConfig(input: AppConfig): AppConfig {
  let config = normalizeConfig(input);
  // 兼容旧版本的默认署名，自动迁移
  if (config.designer === "PTV1") config = { ...config, designer: DEFAULT_DESIGNER };
  return config;
}

/**
 * 读取用户配置。优先级：磁盘文件与 localStorage 热备份中较新的一份。
 * 热备份能覆盖「在 400ms 防抖窗口内退出进程」导致磁盘尚未更新的情况。
 */
export async function loadConfig(): Promise<AppConfig> {
  const cached = readConfigCache();
  let disk: AppConfig | null = null;
  try {
    const raw = await invoke<string | null>("load_config");
    if (raw) {
      const parsed = appConfigSchema.safeParse(JSON.parse(raw));
      if (parsed.success) disk = parsed.data;
      else console.warn("配置校验失败，已忽略磁盘配置", parsed.error);
    }
  } catch (e) {
    console.warn("读取配置失败，尝试使用本地缓存", e);
  }

  // 先选出较新的一份，再做收敛：若在收敛前就落盘，会先写一份未收敛内容、
  // 收敛后又写一次，既多写一次盘又短暂把非法数据（超容量、重复 id）写进磁盘。
  const cachedNewer = !!cached && !!disk && (cached.savedAt ?? 0) > (disk.savedAt ?? 0);
  const picked = cachedNewer ? cached : (disk ?? cached ?? createDefaultConfig());

  // 磁盘/缓存里的配置可能被手工改坏（按钮超出容量、id 重复），统一收敛；
  // 同时兼容旧版本的默认署名（与文件导入共用同一条管线）
  const config = postProcessConfig(picked);
  const migrated = config.groups !== picked.groups || config.designer !== picked.designer;

  // 两种需要落盘的情况，合并为一次写入：
  //   · 采用了较新的热备份（上次可能在防抖窗口内退出）→ 回写磁盘让两份收敛
  //   · 收敛/兼容改写了配置 → 立即落盘，避免下次启动又要在磁盘与缓存间取舍
  if (cachedNewer || migrated) {
    try {
      // saveConfig 只写磁盘；这里用同一个时间戳同步热备份，保持两份一致
      writeCacheRaw(await saveConfig(config));
      return config;
    } catch (e) {
      console.warn("保存配置失败，本次运行使用内存中的配置", e);
    }
  }
  // 未落盘时让缓存镜像当前配置，但必须沿用原时间戳（writeCacheRaw 而非
  // writeConfigCache）：给缓存重新打戳会让它凭空「变新」，导致用户手改
  // shortcuts.json 后，下次启动因缓存更新而丢弃磁盘上的修改。
  writeCacheRaw(config);
  return config;
}

/**
 * 原子保存配置到磁盘。
 *
 * 不在此处写热备份：调用方（scheduleSave）在改动发生时就已同步写入了
 * 更新的缓存。若这里用 `await` 之前的旧快照回写，保存期间产生的新改动
 * 会被旧内容覆盖，恰好破坏热备份要保护的「防抖窗口内退出」场景。
 *
 * 返回带时间戳的实际写入内容，供确实需要同步缓存与磁盘的调用方使用。
 */
export async function saveConfig(config: AppConfig): Promise<AppConfig> {
  const stamped: AppConfig = { ...config, version: CONFIG_VERSION, savedAt: nextStamp() };
  await invoke("save_config", { content: JSON.stringify(stamped, null, 2) });
  return stamped;
}

/** 导出配置到用户选择的位置。 */
export async function exportConfigTo(config: AppConfig): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const target = await save({
    title: "导出快捷管家配置",
    defaultPath: "快捷管家配置.json",
    filters: [{ name: "JSON 配置", extensions: ["json"] }],
  });
  if (!target) return null;
  // 用户可能删掉后缀或手输无后缀名；后端只接受 .json，这里统一补齐
  const finalPath = /\.json$/i.test(target) ? target : `${target}.json`;
  const payload = JSON.stringify({ ...config, version: CONFIG_VERSION }, null, 2);
  await invoke("write_text_to", { path: finalPath, content: payload });
  return finalPath;
}

/**
 * 从文件导入配置。
 * 与启动加载走同一条后处理管线（normalize + 迁移 + 署名兼容），
 * 否则旧版本导出的文件导入后要等下次重启才被迁移，界面状态与文件内容不一致。
 */
export async function importConfigFrom(): Promise<AppConfig | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    title: "导入快捷管家配置",
    multiple: false,
    directory: false,
    filters: [{ name: "JSON 配置", extensions: ["json"] }],
  });
  if (!picked || typeof picked !== "string") return null;
  const raw = await invoke<string>("read_text_from", { path: picked });
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("配置文件不是合法的 JSON");
  }
  const parsed = appConfigSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`配置格式不正确：${parsed.error.issues[0]?.message ?? "未知错误"}`);
  }
  return postProcessConfig(parsed.data);
}
