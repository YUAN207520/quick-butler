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
    // 回写磁盘走 save_config，普通保存不跳过备份轮转
    const saveCalls = invokeMock.mock.calls.filter((c) => c[0] === "save_config");
    expect(saveCalls).toHaveLength(1);
    expect((saveCalls[0]![1] as { skipBackup?: boolean }).skipBackup).toBe(false);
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

  it("IPC 读取失败时不回写磁盘（避免用回退配置覆盖未知内容）", async () => {
    // 后端异常 / 文件被独占：磁盘内容未知。
    // 此时若把缓存或默认配置写回去，可能覆盖掉其实完好的用户数据。
    storage.set(CACHE_KEY, JSON.stringify(makeConfig("缓存内容", 2000)));
    invokeMock.mockRejectedValueOnce(new Error("后端不可用"));

    const config = await persist.loadConfig();

    expect(config.designer).toBe("缓存内容");
    expect(invokeMock.mock.calls.filter((c) => c[0] === "save_config")).toHaveLength(0);
  });

  it("IPC 读取失败且无缓存时使用默认配置，仍不写盘", async () => {
    invokeMock.mockRejectedValueOnce(new Error("后端不可用"));

    const config = await persist.loadConfig();

    expect(config.groups.length).toBeGreaterThan(0);
    expect(invokeMock.mock.calls.filter((c) => c[0] === "save_config")).toHaveLength(0);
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

describe("磁盘配置缺少 savedAt 时以磁盘为准", () => {
  /**
   * 旧版本写的文件、或用户手工编辑后删掉了 savedAt：若按 0 参与比较，
   * 任何缓存都会"更新"，用户在磁盘上手改的内容会被上一个进程的缓存冲掉。
   */
  it("磁盘无 savedAt 时不被缓存覆盖", async () => {
    const diskNoStamp = { ...createDefaultConfig(), designer: "手改内容" };
    delete (diskNoStamp as { savedAt?: number }).savedAt;
    storage.set(
      CACHE_KEY,
      JSON.stringify({ ...createDefaultConfig(), designer: "旧缓存", savedAt: 99999 }),
    );
    invokeMock.mockResolvedValueOnce(JSON.stringify(diskNoStamp));

    const config = await persist.loadConfig();

    expect(config.designer).toBe("手改内容");
  });
});

describe("损坏配置留档", () => {
  const CORRUPT_KEY = "quick-butler:corrupt-config";

  /**
   * 磁盘 JSON 校验失败后，加载流程会用缓存/默认配置回写磁盘，
   * 原文件就此消失。必须先留一份现场，否则用户的配置彻底找不回。
   */
  it("schema 校验失败的原文会被保留", async () => {
    const bad = JSON.stringify({ version: 1, designer: 42, groups: "not-an-array" });
    invokeMock.mockResolvedValueOnce(bad);

    await persist.loadConfig();

    expect(storage.get(CORRUPT_KEY)).toBe(bad);
  });

  it("JSON 语法错误的原文也会被保留", async () => {
    const broken = '{ "version": 1, "groups": [';
    invokeMock.mockResolvedValueOnce(broken);

    await persist.loadConfig();

    expect(storage.get(CORRUPT_KEY)).toBe(broken);
  });

  it("配置正常时不写入留档", async () => {
    invokeMock.mockResolvedValueOnce(JSON.stringify(makeConfig("正常", 1000)));

    await persist.loadConfig();

    expect(storage.has(CORRUPT_KEY)).toBe(false);
  });
});

describe("last-known-good 备份回退", () => {
  /** 主文件损坏（校验失败）时，应改用 load_config_backup 返回的上一版有效配置 */
  it("主文件校验失败时回退到备份并回写主文件", async () => {
    const good = makeConfig("备份内容", 1000);
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "load_config") return Promise.resolve(JSON.stringify({ designer: 42 }));
      if (cmd === "load_config_backup") return Promise.resolve(JSON.stringify(good));
      return Promise.resolve(undefined);
    });

    const config = await persist.loadConfig();

    expect(config.designer).toBe("备份内容");
    // 主文件被修复
    const saves = invokeMock.mock.calls.filter((c) => c[0] === "save_config");
    expect(saves).toHaveLength(1);
    // 从备份恢复的回写必须跳过备份轮转：否则损坏主文件会把 .bak 覆盖掉
    expect((saves[0]![1] as { skipBackup?: boolean }).skipBackup).toBe(true);
  });

  /** 主文件缺失（None）时同样回退备份；首次运行则备份也为 None，走默认配置 */
  it("主文件缺失时回退到备份", async () => {
    const good = makeConfig("备份内容", 1000);
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "load_config") return Promise.resolve(null);
      if (cmd === "load_config_backup") return Promise.resolve(JSON.stringify(good));
      return Promise.resolve(undefined);
    });

    const config = await persist.loadConfig();

    expect(config.designer).toBe("备份内容");
  });

  it("主文件与备份都不可用时使用默认配置", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "load_config_backup") return Promise.resolve("{ broken");
      return Promise.resolve(null);
    });

    const config = await persist.loadConfig();

    expect(config.groups.length).toBeGreaterThan(0);
    expect(invokeMock.mock.calls.filter((c) => c[0] === "save_config")).toHaveLength(0);
  });

  it("主文件正常时不读取备份", async () => {
    invokeMock.mockResolvedValueOnce(JSON.stringify(makeConfig("正常磁盘", 1000)));

    await persist.loadConfig();

    const backupCalls = invokeMock.mock.calls.filter((c) => c[0] === "load_config_backup");
    expect(backupCalls).toHaveLength(0);
  });

  it("IPC 读取失败时不尝试备份（磁盘状态未知）", async () => {
    invokeMock.mockRejectedValueOnce(new Error("后端不可用"));

    await persist.loadConfig();

    const backupCalls = invokeMock.mock.calls.filter((c) => c[0] === "load_config_backup");
    expect(backupCalls).toHaveLength(0);
  });
});
