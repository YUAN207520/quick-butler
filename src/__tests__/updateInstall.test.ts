// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 安装阶段的资源释放。
 *
 * 插件的 close() 会连同后端已下载的字节一起释放，而这些字节正是安装器
 * 运行所依赖的。
 *
 * Windows 上的真实时序是：下载结束 → install() 用 ShellExecuteW 拉起安装器
 * → Rust 侧 process::exit(0)。也就是说 downloadAndInstall 的 promise
 * **永远不会 resolve**，pendingUpdate 也就不会走到置空那一行。若此期间
 * 用户关闭「关于」对话框，卸载逻辑会调用 disposeNativeUpdate()，把安装器
 * 正要读的字节释放掉。
 *
 * 两条路径靠 installPhaseStarted 区分：下载中被关闭是用户主动中断（应释放），
 * 安装器启动后关闭则不能释放。
 */

const stub = {
  close: vi.fn(async () => {}),
  downloadAndInstall: vi.fn(),
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({
    rid: 7,
    currentVersion: "1.0.0",
    version: "9.9.9",
    rawJson: {},
  })),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  // check() 返回 null，让自定义通道成为唯一来源
  check: vi.fn(async () => null),
  Update: class {
    close = stub.close;
    downloadAndInstall = stub.downloadAndInstall;
  },
}));

const { checkForUpdate, clearReleaseCache, disposeNativeUpdate, downloadAndInstall } =
  await import("../lib/update");

/** 让自定义通道返回可安装的新版本 */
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

describe("安装阶段的资源释放", () => {
  afterEach(() => {
    stub.close.mockClear();
    stub.downloadAndInstall.mockReset();
    clearReleaseCache();
    vi.restoreAllMocks();
  });

  it("安装器已拉起（promise 不返回）时，关闭对话框不释放句柄", async () => {
    mockReleases();
    let downloaded: () => void = () => {};
    const downloadDone = new Promise<void>((resolve) => {
      downloaded = resolve;
    });

    stub.downloadAndInstall.mockImplementation(async (cb: (e: unknown) => void) => {
      cb({ event: "Started", data: { contentLength: 100 } });
      cb({ event: "Progress", data: { chunkLength: 100 } });
      cb({ event: "Finished", data: {} });
      downloaded();
      // 模拟 Windows：安装器启动后进程直接退出，promise 永不 resolve
      return new Promise<void>(() => {});
    });

    await checkForUpdate(50);
    void downloadAndInstall(() => {});
    await downloadDone;

    // 此刻正是「安装器在跑、应用还没退出」的窗口
    await disposeNativeUpdate();
    expect(stub.close).not.toHaveBeenCalled();
  });

  it("下载失败时不进入安装阶段，句柄可以正常释放", async () => {
    mockReleases();
    stub.downloadAndInstall.mockImplementation(async (cb: (e: unknown) => void) => {
      cb({ event: "Started", data: { contentLength: 100 } });
      cb({ event: "Progress", data: { chunkLength: 50 } });
      throw new Error("network down");
    });

    await checkForUpdate(50);
    await expect(downloadAndInstall(() => {})).rejects.toThrow("network down");

    // 下载阶段失败：重试或关闭对话框都应能正常回收资源
    await disposeNativeUpdate();
    expect(stub.close).toHaveBeenCalledTimes(1);
  });
});
describe("安装阶段标记的复位", () => {
  afterEach(() => {
    stub.close.mockClear();
    stub.downloadAndInstall.mockReset();
    clearReleaseCache();
    vi.restoreAllMocks();
  });

  /**
   * 正常情况下 Windows 上安装器一拉起进程就退出，downloadAndInstall
   * 永远不返回。若它真的返回了，说明安装器没接管进程，此时必须把
   * 安装阶段标记复位——否则之后每次 dispose 都会被拦住，句柄再也
   * 回收不了，还会越积越多。
   */
  it("安装流程正常返回后，标记复位，后续句柄仍可释放", async () => {
    mockReleases();
    let call = 0;
    stub.downloadAndInstall.mockImplementation(async (cb: (e: unknown) => void) => {
      call += 1;
      cb({ event: "Started", data: { contentLength: 100 } });
      cb({ event: "Finished", data: {} });
      // 第一次正常返回（模拟安装器没接管进程），之后不再发生
    });

    await checkForUpdate(50);
    await downloadAndInstall(() => {});
    expect(call).toBe(1);

    // 标记必须已复位；重新检查一次拿到新句柄后应能正常释放
    mockReleases();
    await checkForUpdate(50);
    await disposeNativeUpdate();
    expect(stub.close).toHaveBeenCalledTimes(1);
  });
});
