import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ipc.ts 诊断相关命令：openLogDir 的返回与异常兜底、
 * logFrontendError 的「尽力而为、绝不抛出」保证。
 */

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const { logFrontendError, openLogDir } = await import("../lib/ipc");

beforeEach(() => {
  invokeMock.mockReset().mockResolvedValue({ ok: true, message: "已打开日志目录" });
});

describe("openLogDir", () => {
  it("成功时把后端结果原样透传", async () => {
    const res = await openLogDir();

    expect(invokeMock).toHaveBeenCalledWith("open_log_dir");
    expect(res).toEqual({ ok: true, message: "已打开日志目录" });
  });

  it("IPC 异常时返回失败结果而不是抛出", async () => {
    invokeMock.mockRejectedValue(new Error("命令不存在"));

    const res = await openLogDir();

    expect(res.ok).toBe(false);
    expect(res.message).toContain("打开日志目录失败");
    expect(res.message).toContain("命令不存在");
  });
});

describe("logFrontendError", () => {
  it("通过 IPC 把消息交给后端日志", () => {
    logFrontendError("TypeError: x is undefined");

    expect(invokeMock).toHaveBeenCalledWith("log_frontend_error", {
      message: "TypeError: x is undefined",
    });
  });

  it("IPC 拒绝时不产生未处理的 Promise 拒绝（不影响错误上报链路）", async () => {
    invokeMock.mockRejectedValue(new Error("后端不可用"));

    expect(() => logFrontendError("boom")).not.toThrow();
    // 让被吞掉的 rejection 走完微任务队列，没有 unhandledRejection 即通过
    await Promise.resolve();
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("invoke 同步抛错时同样被吞掉", () => {
    invokeMock.mockImplementation(() => {
      throw new Error("同步异常");
    });

    expect(() => logFrontendError("boom")).not.toThrow();
  });
});
