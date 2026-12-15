// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useFocusTrap } from "../hooks/useFocusTrap";

// 未启用 vitest globals，RTL 不会自动清理，需手动卸载避免上一个用例的 DOM 残留
afterEach(cleanup);

/** 容器外有一个按钮，用来验证 Tab 不会逃出去 */
function Harness() {
  const [open, setOpen] = useState(true);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  return (
    <div>
      <button onClick={() => setOpen(false)}>外部按钮</button>
      {open && (
        <div ref={trapRef} role="dialog" aria-modal="true">
          <button>第一个</button>
          <button>第二个</button>
          <button>最后一个</button>
        </div>
      )}
    </div>
  );
}

describe("useFocusTrap", () => {
  it("Tab 从最后一个元素跳到第一个，不逃到容器外", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    // 先聚焦到容器内最后一个元素
    screen.getByText("最后一个").focus();
    expect(document.activeElement).toBe(screen.getByText("最后一个"));

    await user.tab();

    // 应回卷到容器内第一个，而不是外部按钮
    expect(document.activeElement).toBe(screen.getByText("第一个"));
  });

  it("Shift+Tab 从第一个元素回卷到最后一个", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    screen.getByText("第一个").focus();
    await user.tab({ shift: true });

    expect(document.activeElement).toBe(screen.getByText("最后一个"));
  });

  it("容器中段的 Tab 保持原生顺序", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    screen.getByText("第一个").focus();
    await user.tab();

    expect(document.activeElement).toBe(screen.getByText("第二个"));
  });

  it("卸载后把焦点还给打开前的元素", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const outside = screen.getByText("外部按钮");
    outside.focus();
    expect(document.activeElement).toBe(outside);

    // 卸载容器
    await user.click(outside);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(outside);
  });
});
