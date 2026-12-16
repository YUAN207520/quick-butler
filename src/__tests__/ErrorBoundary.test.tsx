// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../components/ErrorBoundary";

afterEach(cleanup);

/** 渲染期抛错的组件，用来触发错误边界 */
function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("渲染炸了");
  return <div>正常内容</div>;
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    // React 会把捕获到的错误打到 console.error，测试里屏蔽以免噪音
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("子组件正常渲染时透传内容", () => {
    render(
      <ErrorBoundary>
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );
    expect(screen.getByText("正常内容")).toBeInTheDocument();
  });

  it("子组件渲染抛错时显示降级界面，并带出错误信息", () => {
    // 回归用例：没有错误边界时整棵树卸载，用户只看到空白窗口
    render(
      <ErrorBoundary>
        <Boom shouldThrow />
      </ErrorBoundary>,
    );

    expect(screen.getByText("界面出错了")).toBeInTheDocument();
    expect(screen.getByText("渲染炸了")).toBeInTheDocument();
    // 必须给出可操作的出口，而不是让用户只能杀进程
    expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
  });

  it("点「返回」清除错误状态后可重新渲染子树", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ErrorBoundary>
        <Boom shouldThrow />
      </ErrorBoundary>,
    );

    expect(screen.getByText("界面出错了")).toBeInTheDocument();

    // 先让子树恢复正常，再点「返回」重试渲染
    rerender(
      <ErrorBoundary>
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );
    await user.click(screen.getByRole("button", { name: "返回" }));

    expect(screen.getByText("正常内容")).toBeInTheDocument();
  });
});
