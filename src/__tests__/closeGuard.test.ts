import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 关闭守卫（closeGuard）行为测试：幂等安装、正常关闭、flush 失败后的
 * 取消/确认分支、重入保护、异常后复位（否则窗口会永远关不掉）。
 */

type CloseHandler = (event: { preventDefault: () => void }) => Promise<void>;

const mocks = vi.hoisted(() => ({
  destroy: vi.fn(),
  close: vi.fn(),
  onCloseRequested: vi.fn(),
  flushPendingSave: vi.fn(),
  confirmDialog: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    destroy: mocks.destroy,
    close: mocks.close,
    onCloseRequested: mocks.onCloseRequested,
  }),
}));

vi.mock("../store/configStore", () => ({
  useConfigStore: {
    getState: () => ({ flushPendingSave: mocks.flushPendingSave }),
  },
}));

vi.mock("../components/ConfirmDialog", () => ({
  confirmDialog: mocks.confirmDialog,
}));

import { __resetCloseGuardForTests, ensureCloseGuard, requestCloseWindow } from "../lib/closeGuard";

beforeEach(() => {
  __resetCloseGuardForTests();
  mocks.destroy.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.onCloseRequested.mockReset().mockResolvedValue(() => {});
  mocks.flushPendingSave.mockReset().mockResolvedValue(true);
  mocks.confirmDialog.mockReset().mockResolvedValue(false);
});

/** 安装守卫并取出注册给 onCloseRequested 的回调 */
async function installGuard(): Promise<CloseHandler> {
  await ensureCloseGuard();
  const handler = mocks.onCloseRequested.mock.calls[0]![0] as CloseHandler;
  expect(typeof handler).toBe("function");
  return handler;
}

const makeEvent = () => ({ preventDefault: vi.fn() });

describe("ensureCloseGuard 安装", () => {
  it("幂等：重复调用只注册一次 onCloseRequested", async () => {
    expect(await ensureCloseGuard()).toBe(true);
    expect(await ensureCloseGuard()).toBe(true);
    expect(mocks.onCloseRequested).toHaveBeenCalledTimes(1);
  });

  it("注册失败时返回 false 且允许下次重试", async () => {
    mocks.onCloseRequested.mockRejectedValueOnce(new Error("无 IPC"));
    expect(await ensureCloseGuard()).toBe(false);

    expect(await ensureCloseGuard()).toBe(true);
    expect(mocks.onCloseRequested).toHaveBeenCalledTimes(2);
  });
});

describe("关闭流程", () => {
  it("flush 成功后直接 destroy，且先 preventDefault 接管默认关闭", async () => {
    const handler = await installGuard();
    const event = makeEvent();

    await handler(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(mocks.flushPendingSave).toHaveBeenCalledTimes(1);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it("flush 失败且用户取消：不 destroy，且下一次关闭仍能触发", async () => {
    mocks.flushPendingSave.mockResolvedValue(false);
    mocks.confirmDialog.mockResolvedValue(false);
    const handler = await installGuard();

    await handler(makeEvent());

    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.destroy).not.toHaveBeenCalled();

    // closing 已复位：再点一次关闭应重新走完整流程
    mocks.flushPendingSave.mockResolvedValue(true);
    await handler(makeEvent());
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("flush 抛异常按失败处理，用户确认后仍销毁窗口", async () => {
    mocks.flushPendingSave.mockRejectedValue(new Error("IPC 挂了"));
    mocks.confirmDialog.mockResolvedValue(true);
    const handler = await installGuard();

    await handler(makeEvent());

    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("关闭流程进行中收到重复请求会被忽略", async () => {
    let releaseFlush!: (ok: boolean) => void;
    mocks.flushPendingSave.mockImplementation(
      () => new Promise<boolean>((resolve) => (releaseFlush = resolve)),
    );
    const handler = await installGuard();

    const first = handler(makeEvent());
    const second = handler(makeEvent());
    releaseFlush(true);
    await Promise.all([first, second]);

    expect(mocks.flushPendingSave).toHaveBeenCalledTimes(1);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("destroy 抛异常后复位关闭状态，窗口仍可再次尝试关闭", async () => {
    mocks.destroy.mockRejectedValueOnce(new Error("销毁失败"));
    const handler = await installGuard();

    await expect(handler(makeEvent())).rejects.toThrow("销毁失败");

    // 若不复位 closing，下一次关闭会被开头 guard 静默吞掉
    await handler(makeEvent());
    expect(mocks.destroy).toHaveBeenCalledTimes(2);
  });
});

describe("requestCloseWindow", () => {
  it("守卫可用时通过 win.close() 走 CloseRequested 统一路径", async () => {
    await requestCloseWindow();

    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.destroy).not.toHaveBeenCalled();
    expect(mocks.flushPendingSave).not.toHaveBeenCalled();
  });

  it("守卫不可用时回退：flush 失败且用户取消则不关闭", async () => {
    mocks.onCloseRequested.mockRejectedValue(new Error("无 IPC"));
    mocks.flushPendingSave.mockResolvedValue(false);
    mocks.confirmDialog.mockResolvedValue(false);

    await requestCloseWindow();

    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("守卫不可用时回退：flush 成功后直接 close", async () => {
    mocks.onCloseRequested.mockRejectedValue(new Error("无 IPC"));
    mocks.flushPendingSave.mockResolvedValue(true);

    await requestCloseWindow();

    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});
