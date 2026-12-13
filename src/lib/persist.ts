import { invoke } from "@tauri-apps/api/core";
import { appConfigSchema, CONFIG_VERSION, DEFAULT_DESIGNER, type AppConfig } from "../types/config";
import { createDefaultConfig } from "./defaults";
import { migrateClearDefaults } from "./migrations";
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
function writeCacheRaw(config: AppConfig): void {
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
 * 配置后处理管线：收敛非法数据 + 执行一次性迁移 + 兼容旧署名。
 * 启动加载与文件导入共用，保证两条入口得到相同的最终形态。
 */
function postProcessConfig(input: AppConfig): AppConfig {
  let config = normalizeConfig(input);
  // 一次性迁移：清空旧版本内置的示例按钮（保留分组结构）
  const migration = migrateClearDefaults(config);
  config = migration.config;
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

  let config: AppConfig;
  /** 是否已经通过 saveConfig 落盘（它会同时刷新磁盘与缓存的时间戳） */
  let persisted = false;
  if (disk && cached) {
    const cachedNewer = (cached.savedAt ?? 0) > (disk.savedAt ?? 0);
    config = cachedNewer ? cached : disk;
    if (cachedNewer) {
      // 热备份更新（上次可能在防抖窗口内退出）：回写磁盘让两份收敛
      try {
        await saveConfig(config);
        persisted = true;
      } catch (e) {
        console.warn("恢复热备份到磁盘失败", e);
      }
    }
  } else {
    config = disk ?? cached ?? createDefaultConfig();
  }

  // 磁盘/缓存里的配置可能被手工改坏（按钮超出容量、id 重复），统一收敛；
  // 同时执行一次性迁移与旧署名兼容（与文件导入共用同一条管线）
  const processed = postProcessConfig(config);
  const migrated = processed.groups !== config.groups || processed.designer !== config.designer;
  config = processed;

  // 迁移改写了配置：立即落盘，避免下次启动又要在磁盘与缓存之间做取舍
  if (migrated) {
    try {
      await saveConfig(config);
      persisted = true;
    } catch (e) {
      console.warn("保存迁移后的配置失败", e);
    }
  }
  // 未落盘时让缓存镜像当前配置，但必须沿用原时间戳（writeCacheRaw 而非
  // writeConfigCache）：给缓存重新打戳会让它凭空「变新」，导致用户手改
  // shortcuts.json 后，下次启动因缓存更新而丢弃磁盘上的修改。
  if (!persisted) writeCacheRaw(config);
  return config;
}

/** 原子保存配置（磁盘 + 热备份同步更新，两处共用同一时间戳）。 */
export async function saveConfig(config: AppConfig): Promise<void> {
  const stamped: AppConfig = { ...config, version: CONFIG_VERSION, savedAt: nextStamp() };
  await invoke("save_config", { content: JSON.stringify(stamped, null, 2) });
  writeCacheRaw(stamped);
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
