import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 长期运行压力测试：反复「检查 → 接管 → 释放」多轮后，句柄必须全部回收。
 *
 * 用户会长期驻留，后台检查与「关于」对话框各自反复走这条路径。
 * 任何一处漏 close 都会在几天内累积成资源表膨胀。
 */

/** 当前仍未被 close 的句柄数，由 mock 的 Update 自行维护 */
let liveHandles = 0;
/** 累计 close 次数 */
const closeCalls = { n: 0 };

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({
    rid: 1,
    currentVersion: "1.0.0",
    version: "9.9.9",
    rawJson: {},
  })),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  // 插件通道返回 null，让自定义通道成为唯一来源
  check: vi.fn(async () => null),
  Update: class {
    private closed = false;
    constructor() {
      liveHandles += 1;
    }
    close = async () => {
      // 幂等：重复 close 不应把计数减成负数
      if (this.closed) return;
      this.closed = true;
      liveHandles -= 1;
      closeCalls.n += 1;
    };
    downloadAndInstall = vi.fn();
  },
}));

const { checkForUpdate, clearReleaseCache, disposeNativeUpdate } = await import("../lib/update");

function mockReleases(): void {
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    json: async () => [
      {
        tag_name: "v9.9.9",
        draft: false,
        prerelease: false,
        assets: [
          { name: "latest.json", id: 1 },
          { name: "app_9.9.9_x64-setup.exe", id: 2 },
        ],
      },
    ],
  })) as unknown as typeof fetch;
}

describe("长期反复检查不泄漏句柄", () => {
  afterEach(() => {
    clearReleaseCache();
    vi.restoreAllMocks();
  });

  it("连续 200 轮检查与释放后，无句柄残留", async () => {
    mockReleases();
    liveHandles = 0;

    for (let i = 0; i < 200; i += 1) {
      // 每轮：先 dispose 上一轮，再接管一个新句柄
      await checkForUpdate(50);
      // 模拟用户时不时关闭对话框，触发释放
      if (i % 3 === 2) await disposeNativeUpdate();
    }
    await disposeNativeUpdate();

    // 所有创建过的句柄都必须被 close，一个都不能漏
    expect(liveHandles).toBe(0);
    expect(closeCalls.n).toBe(200);
  });

  /**
   * 并发检查是真实的：对话框打开即自动检查，用户还能同时点「检查更新」。
   * 两次检查各拿到一个句柄，后完成者的 adoptUpdate 会覆盖前一个——
   * 若覆盖时不关旧句柄，就会直接漏掉（且不会被任何 dispose 捞到）。
   */
  it("并发检查覆盖句柄时，被覆盖的那个也会被释放", async () => {
    mockReleases();
    liveHandles = 0;
    closeCalls.n = 0;

    // 同时发起两次检查（第一次的 dispose 阶段与第二次交错）
    await Promise.all([checkForUpdate(50), checkForUpdate(50)]);

    // 两次检查各造一个句柄，覆盖时旧的必须被关，收尾关掉留下的那个
    await disposeNativeUpdate();

    expect(liveHandles).toBe(0);
    expect(closeCalls.n).toBe(2);
  });
});
