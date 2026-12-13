import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../types/config";
import { createDefaultConfig } from "../lib/defaults";

/**
 * loadConfig 的磁盘 / 热备份收敛逻辑测试。
 * 重点锁定时间戳语义：未落盘时缓存镜像必须沿用原时间戳，
 * 否则缓存会凭空「变新」，导致用户手改 shortcuts.json 后被旧缓存覆盖。
 */

type PersistModule = typeof import("../lib/persist");
let persist: PersistModule;
let invokeMock: ReturnType<typeof vi.fn>;
let storage: Map<string, string>;

const CACHE_KEY = "quick-butler:config-cache";

beforeEach(async () => {
  vi.resetModules();
  storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
      clear: () => storage.clear(),
    },
  });

  invokeMock = vi.fn().mockResolvedValue(null);
  vi.doMock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
  persist = await import("../lib/persist");
});

afterEach(() => {
  vi.doUnmock("@tauri-apps/api/core");
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

/** 构造一份合法配置，designer 用作内容区分标记 */
const makeConfig = (designer: string, savedAt: number): AppConfig => ({
  ...createDefaultConfig(),
  designer,
  savedAt,
});

const readCache = (): AppConfig => JSON.parse(storage.get(CACHE_KEY)!) as AppConfig;

describe("loadConfig 时间戳收敛", () => {
  it("磁盘与缓存时间戳相同时采用磁盘内容（手工修改不被缓存覆盖）", async () => {
    // 用户手改磁盘文件但未改 savedAt：两份戳相同
    const disk = makeConfig("磁盘手改", 1000);
    storage.set(CACHE_KEY, JSON.stringify(makeConfig("旧缓存", 1000)));
    invokeMock.mockResolvedValueOnce(JSON.stringify(disk));

    const config = await persist.loadConfig();

    expect(config.designer).toBe("磁盘手改");
  });

  it("缓存更新时采用缓存并回写磁盘", async () => {
    storage.set(CACHE_KEY, JSON.stringify(makeConfig("新缓存", 2000)));
    invokeMock.mockResolvedValueOnce(JSON.stringify(makeConfig("旧磁盘", 1000)));

    const config = await persist.loadConfig();

    expect(config.designer).toBe("新缓存");
    // 回写磁盘走 save_config
    const saveCalls = invokeMock.mock.calls.filter((c) => c[0] === "save_config");
    expect(saveCalls).toHaveLength(1);
  });

  it("只有磁盘时不抬高缓存时间戳", async () => {
    // 核心回归：缓存镜像必须沿用磁盘的 savedAt，不能重新打戳
    const disk = makeConfig("仅磁盘", 1000);
    invokeMock.mockResolvedValueOnce(JSON.stringify(disk));

    await persist.loadConfig();

    expect(readCache().savedAt).toBe(1000);
    expect(readCache().designer).toBe("仅磁盘");
    // 未发生迁移等改写，不应额外写盘
    expect(invokeMock.mock.calls.filter((c) => c[0] === "save_config")).toHaveLength(0);
  });

  it("只有缓存时采用缓存内容", async () => {
    storage.set(CACHE_KEY, JSON.stringify(makeConfig("仅缓存", 3000)));

    const config = await persist.loadConfig();

    expect(config.designer).toBe("仅缓存");
  });

  it("磁盘与缓存都不存在时生成默认配置", async () => {
    const config = await persist.loadConfig();
    const defaults = createDefaultConfig();

    expect(config.groups).toHaveLength(defaults.groups.length);
    // 默认配置无需写盘
    expect(invokeMock.mock.calls.filter((c) => c[0] === "save_config")).toHaveLength(0);
  });

  it("连续两次启动不会让缓存凭空变新", async () => {
    // 第一次：仅磁盘，缓存镜像写回
    invokeMock.mockResolvedValueOnce(JSON.stringify(makeConfig("磁盘内容", 1000)));
    await persist.loadConfig();
    const firstStamp = readCache().savedAt;

    // 第二次：模拟用户手改磁盘内容但戳不变
    vi.resetModules();
    invokeMock = vi.fn().mockResolvedValue(JSON.stringify(makeConfig("手改后", 1000)));
    vi.doMock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
    persist = await import("../lib/persist");

    const config = await persist.loadConfig();

    expect(firstStamp).toBe(1000);
    expect(config.designer).toBe("手改后");
  });
});

describe("importConfigFrom 后处理管线", () => {
  it("导入旧署名配置时立即完成迁移，无需等重启", async () => {
    // 旧版本导出的文件：designer 仍是 PTV1
    const legacy = { ...createDefaultConfig(), designer: "PTV1" };
    vi.doMock("@tauri-apps/plugin-dialog", () => ({
      open: vi.fn().mockResolvedValue("D:\\backup\\old.json"),
    }));
    invokeMock.mockResolvedValueOnce(JSON.stringify(legacy));

    const config = await persist.importConfigFrom();

    expect(config?.designer).toBe("Zheng Zhongping");
    vi.doUnmock("@tauri-apps/plugin-dialog");
  });

  it("导入含重复 id 的配置会被收敛", async () => {
    const base = createDefaultConfig();
    const broken = {
      ...base,
      groups: [base.groups[0]!, { ...base.groups[0]! }],
    };
    vi.doMock("@tauri-apps/plugin-dialog", () => ({
      open: vi.fn().mockResolvedValue("D:\\backup\\dup.json"),
    }));
    invokeMock.mockResolvedValueOnce(JSON.stringify(broken));

    const config = await persist.importConfigFrom();

    expect(config!.groups[0]!.id).not.toBe(config!.groups[1]!.id);
    vi.doUnmock("@tauri-apps/plugin-dialog");
  });

  it("用户取消选择时返回 null", async () => {
    vi.doMock("@tauri-apps/plugin-dialog", () => ({
      open: vi.fn().mockResolvedValue(null),
    }));

    expect(await persist.importConfigFrom()).toBeNull();
    vi.doUnmock("@tauri-apps/plugin-dialog");
  });
});
