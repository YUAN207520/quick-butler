// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 窗口控制按钮只有图标（title 在部分读屏/触屏上不播报），
 * aria-label 是读屏用户识别三个按钮的唯一途径。
 */

const minimize = vi.fn().mockResolvedValue(undefined);
const toggleMaximize = vi.fn().mockResolvedValue(undefined);
const isMaximized = vi.fn().mockResolvedValue(false);
const onResized = vi.fn().mockResolvedValue(() => {});
const close = vi.fn().mockResolvedValue(undefined);

const requestCloseWindow = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.doMock("@tauri-apps/api/window", () => ({
    getCurrentWindow: () => ({
      minimize,
      toggleMaximize,
      isMaximized,
      onResized,
      close,
    }),
  }));
  vi.doMock("../lib/closeGuard", () => ({
    requestCloseWindow,
    ensureCloseGuard: vi.fn().mockResolvedValue(true),
  }));
});

afterEach(() => {
  cleanup();
  vi.doUnmock("@tauri-apps/api/window");
  vi.doUnmock("../lib/closeGuard");
  vi.clearAllMocks();
});

describe("Titlebar 窗口控制按钮", () => {
  it("三个按钮都有可读的无障碍名称", async () => {
    const { Titlebar } = await import("../components/Titlebar");
    render(<Titlebar />);

    expect(await screen.findByRole("button", { name: "最小化" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最大化" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
  });

  it("最大化后按钮名称变为向下还原", async () => {
    isMaximized.mockResolvedValue(true);
    const { Titlebar } = await import("../components/Titlebar");
    render(<Titlebar />);

    expect(await screen.findByRole("button", { name: "向下还原" })).toBeInTheDocument();
  });

  it("点击关闭走统一的关闭守卫，不直接调用窗口 destroy", async () => {
    const { Titlebar } = await import("../components/Titlebar");
    render(<Titlebar />);

    await screen.findByRole("button", { name: "关闭" });
    screen.getByRole("button", { name: "关闭" }).click();

    expect(requestCloseWindow).toHaveBeenCalledTimes(1);
  });
});
