import { invoke } from "@tauri-apps/api/core";
import { appConfigSchema, CONFIG_VERSION, DEFAULT_DESIGNER, groupCapacity, isPlaceholder, type AppConfig, type SingleKind } from "../types/config";
import { createDefaultConfig } from "./defaults";
import { makeId } from "./id";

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
  if (disk && cached) {
    const cachedNewer = (cached.savedAt ?? 0) > (disk.savedAt ?? 0);
    config = cachedNewer ? cached : disk;
    if (cachedNewer) {
      // 热备份更新（上次可能在防抖窗口内退出）：回写磁盘让两份收敛
      try {
        await saveConfig(config);
      } catch (e) {
        console.warn("恢复热备份到磁盘失败", e);
      }
    }
  } else {
    config = disk ?? cached ?? createDefaultConfig();
  }

  // 磁盘/缓存里的配置可能被手工改坏（按钮超出容量、id 重复），统一收敛
  config = normalizeConfig(config);
  // 一次性迁移：把内置默认分组最后一行升级为超级按钮
  const migration = migrateSuperButtons(config);
  config = migration.config;

  // 兼容旧版本的默认署名，自动迁移
  if (config.designer === "PTV1") config = { ...config, designer: DEFAULT_DESIGNER };
  writeConfigCache(config);
  // 迁移改写了配置：立即落盘，避免下次启动又要在磁盘与缓存之间做取舍
  if (migration.changed) {
    try {
      await saveConfig(config);
    } catch (e) {
      console.warn("保存迁移后的配置失败", e);
    }
  }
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

const MIGRATION_SUPER_BUTTONS = "2026-12-super-buttons";

/**
 * 一次性迁移：把「项目管理」「测试工具」两组最后一行的四个按钮转成超级按钮。
 * 只在用户配置仍是内置默认按钮时改写，用户自己改过的按钮保持原样；
 * 迁移 id 记入 config.migrations，避免每次启动重复执行。
 */
function migrateSuperButtons(config: AppConfig): { config: AppConfig; changed: boolean } {
  if (config.migrations.includes(MIGRATION_SUPER_BUTTONS)) return { config, changed: false };

  const plans: Record<string, { label: string; items: { kind: SingleKind; target: string }[] }[]> = {
    group_project: [
      {
        label: "超级办公",
        items: [
          { kind: "url", target: "https://kimi.moonshot.cn/" },
          { kind: "url", target: "https://www.notion.so/" },
        ],
      },
      {
        label: "超级开发",
        items: [
          { kind: "app", target: "%WINDIR%\\System32\\notepad.exe" },
          { kind: "app", target: "%WINDIR%\\System32\\cmd.exe" },
          { kind: "dir", target: "%USERPROFILE%\\Documents" },
        ],
      },
    ],
    group_test: [
      {
        label: "超级调试",
        items: [
          { kind: "app", target: "%WINDIR%\\System32\\cmd.exe" },
          { kind: "dir", target: "%USERPROFILE%\\Downloads" },
        ],
      },
      {
        label: "超级资料",
        items: [
          { kind: "dir", target: "%USERPROFILE%\\Pictures" },
          { kind: "dir", target: "%USERPROFILE%\\Documents" },
          { kind: "url", target: "https://www.baidu.com/" },
        ],
      },
    ],
  };

  const groups = config.groups.map((group) => {
    const plan = plans[group.id];
    if (!plan) return group;
    // 只处理仍然占满的默认分组：最后一行的按钮必须是未改动的默认按钮
    if (group.buttons.length < groupCapacity(group)) return group;

    const buttons = [...group.buttons];
    const lastRowStart = group.buttons.length - group.columns;
    let changed = false;
    for (let i = 0; i < plan.length && i < group.columns; i += 1) {
      const idx = lastRowStart + i;
      const cur = buttons[idx];
      if (!cur || isPlaceholder(cur) || cur.kind === "multi") continue;
      buttons[idx] = {
        ...cur,
        label: plan[i].label,
        kind: "multi",
        target: "",
        args: [],
        workDir: undefined,
        items: plan[i].items.map((it) => ({ kind: it.kind, target: it.target, args: [] })),
        accent: "rainbow",
        note: cur.note,
      };
      changed = true;
    }
    return changed ? { ...group, buttons } : group;
  });

  const anyChanged = groups.some((g, i) => g !== config.groups[i]);
  return {
    config: {
      ...config,
      groups,
      // 没有可改写的分组也记录迁移 id，避免每次启动重复扫描
      migrations: [...config.migrations, MIGRATION_SUPER_BUTTONS],
    },
    changed: anyChanged,
  };
}

/**
 * 把配置收敛到合法范围：
 * - 按钮数量截断到分组容量（超出容量的按钮会被网格溢出隐藏，永久不可见）
 * - 分组 id / 按钮 id 去重（重复 id 会导致 React key 冲突与操作错位）
 */
function normalizeConfig(config: AppConfig): AppConfig {
  const groupIds = new Set<string>();
  const buttonIds = new Set<string>();
  const groups = config.groups.map((group) => {
    let gid = group.id;
    if (groupIds.has(gid)) gid = makeId("group");
    groupIds.add(gid);

    const capacity = groupCapacity(group);
    // 超容量时优先保留真实按钮，其次才是占位符，避免被占位符挤掉用户数据
    let kept = group.buttons;
    if (kept.length > capacity) {
      const real = kept.filter((b) => !isPlaceholder(b));
      const pads = kept.filter((b) => isPlaceholder(b));
      kept = [...real, ...pads].slice(0, capacity);
    }

    const buttons = kept.map((button) => {
      if (!buttonIds.has(button.id)) {
        buttonIds.add(button.id);
        return button;
      }
      const bid = makeId("btn");
      buttonIds.add(bid);
      return { ...button, id: bid };
    });

    return { ...group, id: gid, buttons };
  });
  return { ...config, groups };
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
  return normalizeConfig(parsed.data);
}