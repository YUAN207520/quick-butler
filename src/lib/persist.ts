import { invoke } from "@tauri-apps/api/core";
import { appConfigSchema, CONFIG_VERSION, type AppConfig } from "../types/config";
import { createDefaultConfig } from "./defaults";

const CACHE_KEY = "quick-butler:config-cache";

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

/** 把配置写入本地缓存；下次启动首帧直接使用。 */
export function writeConfigCache(config: AppConfig): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...config, version: CONFIG_VERSION }));
  } catch {
    // 缓存失败不影响主流程
  }
}

/** 读取用户配置；文件不存在或损坏时回退到内置默认配置。 */
export async function loadConfig(): Promise<AppConfig> {
  try {
    const raw = await invoke<string | null>("load_config");
    if (!raw) return createDefaultConfig();
    const parsed = appConfigSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      const config = parsed.data;
      // 兼容旧版本的默认署名，自动迁移
      if (config.designer === "PTV1") config.designer = "Zheng Zhongping";
      writeConfigCache(config);
      return config;
    }
    console.warn("配置校验失败，已回退到默认配置", parsed.error);
    return createDefaultConfig();
  } catch (e) {
    console.warn("读取配置失败，已回退到默认配置", e);
    return createDefaultConfig();
  }
}

/** 原子保存配置。 */
export async function saveConfig(config: AppConfig): Promise<void> {
  const payload = JSON.stringify({ ...config, version: CONFIG_VERSION }, null, 2);
  await invoke("save_config", { content: payload });
  writeConfigCache(config);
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
  const payload = JSON.stringify({ ...config, version: CONFIG_VERSION }, null, 2);
  await invoke("write_text_to", { path: target, content: payload });
  return target;
}

/** 从文件导入配置。 */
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
  const parsed = appConfigSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`配置格式不正确：${parsed.error.issues[0]?.message ?? "未知错误"}`);
  }
  return parsed.data;
}