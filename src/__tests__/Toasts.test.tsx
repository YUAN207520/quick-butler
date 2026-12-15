// @vitest-environment jsdom
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastStack, useToasts, type ToastItem } from "../components/Toasts";

describe("ToastStack", () => {
  it("渲染纯文本提示时不出现操作按钮", () => {
    const items: ToastItem[] = [{ id: 1, kind: "success", text: "已保存" }];
    render(<ToastStack items={items} />);

    expect(screen.getByText("已保存")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("带 action 的提示渲染操作按钮并响应点击", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const items: ToastItem[] = [
      {
        id: 2,
        kind: "error",
        text: "路径不存在",
        action: { label: "去编辑", onClick },
      },
    ];
    render(<ToastStack items={items} />);

    const btn = screen.getByRole("button", { name: "去编辑" });
    await user.click(btn);

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("useToasts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("普通提示 1.5 秒后自动消失", () => {
    const { result } = renderHook(() => useToasts());

    act(() => {
      result.current.error("出错了");
    });
    expect(result.current.items).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.items).toHaveLength(0);
  });

  it("带 action 的提示停留 6 秒，给用户留出点击时间", () => {
    const { result } = renderHook(() => useToasts());

    act(() => {
      result.current.error("路径不存在", { label: "去编辑", onClick: () => {} });
    });

    // 1.5 秒时仍在：这是与普通提示的关键差异
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.items).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(result.current.items).toHaveLength(0);
  });

  it("点击 action 后先关闭提示再执行回调", () => {
    const { result } = renderHook(() => useToasts());
    const onClick = vi.fn();

    act(() => {
      result.current.error("路径不存在", { label: "去编辑", onClick });
    });

    const action = result.current.items[0]?.action;
    expect(action).toBeDefined();

    act(() => {
      action!.onClick();
    });

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(result.current.items).toHaveLength(0);
  });

  it("连续提示只保留最新一条，且重置计时", () => {
    const { result } = renderHook(() => useToasts());

    act(() => {
      result.current.success("第一条");
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      result.current.info("第二条");
    });

    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]?.text).toBe("第二条");

    // 从「第二条」开始重新计 1.5 秒，而非沿用第一条的计时
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.items).toHaveLength(1);
  });
});
