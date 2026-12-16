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

/** 与真实用法一致：hook 在抽屉组件内部，只在打开时挂载 */
function Drawer({ onClose }: { onClose: () => void }) {
  const trapRef = useFocusTrap<HTMLDivElement>(true);
  return (
    <div ref={trapRef} role="dialog">
      {/* autoFocus 在 commit 阶段生效，早于 effect；用于验证 restoreRef 的记录时机 */}
      <input autoFocus placeholder="名称" />
      <button data-testid="close" onClick={onClose}>
        关闭
      </button>
    </div>
  );
}

function AutoFocusHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button data-testid="trigger" onClick={() => setOpen(true)}>
        打开
      </button>
      {open && <Drawer onClose={() => setOpen(false)} />}
    </div>
  );
}

/** 嵌套：外层 trap 与内层 trap 同时存在（模拟抽屉里弹出确认框） */
function NestedHarness() {
  const outerRef = useFocusTrap<HTMLDivElement>(true);
  const innerRef = useFocusTrap<HTMLDivElement>(true);
  return (
    <div>
      <div ref={outerRef} role="dialog" aria-label="外层">
        <button>外层按钮</button>
      </div>
      <div ref={innerRef} role="alertdialog" aria-label="内层">
        <button>内层第一个</button>
        <button>内层最后一个</button>
      </div>
    </div>
  );
}

describe("useFocusTrap", () => {
  it("嵌套时只有最上层 trap 生效，Tab 不会抢回外层", async () => {
    // 回归用例：抽屉里弹出确认框时，若两个 trap 都拦截，
    // 每次 Tab 会被外层拉回再被内层抢回，焦点在内层内部顺序被打断
    const user = userEvent.setup();
    render(<NestedHarness />);

    const first = screen.getByText("内层第一个");
    const last = screen.getByText("内层最后一个");
    first.focus();

    await user.tab();
    // 应正常走到内层第二个元素，而不是被外层 trap 抢走
    expect(document.activeElement).toBe(last);

    await user.tab();
    // 内层最后一个再 Tab → 回卷到内层第一个（最上层 trap 的循环）
    expect(document.activeElement).toBe(first);
  });

  it("抽屉内有 autoFocus 时，关闭后焦点仍回到触发按钮", async () => {
    // 回归用例：restoreRef 若在 useEffect 里记录，读到的是抽屉自己的
    // autoFocus 输入框，卸载时该元素已不存在，焦点会静默落回 body。
    const user = userEvent.setup();
    render(<AutoFocusHarness />);

    const trigger = screen.getByTestId("trigger");
    await user.click(trigger);
    expect(document.activeElement?.tagName).toBe("INPUT");

    await user.click(screen.getByTestId("close"));

    expect(document.activeElement).toBe(trigger);
  });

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

  it("常驻挂载（active 翻转）时，每次关闭都把焦点还给当次的触发按钮", async () => {
    // 回归用例：ConfirmDialog 常驻挂载、用 active=open 控制。
    // 若只在首次渲染记录还原点，记下的永远是 body，
    // 每次确认框关闭后焦点都落回 body 而不是触发它的按钮。
    const user = userEvent.setup();

    function Dialog() {
      const [open, setOpen] = useState(false);
      const trapRef = useFocusTrap<HTMLDivElement>(open);
      return (
        <div>
          <button data-testid="trigger-a" onClick={() => setOpen(true)}>
            打开A
          </button>
          <button data-testid="trigger-b" onClick={() => setOpen(true)}>
            打开B
          </button>
          {open && (
            <div ref={trapRef} role="alertdialog">
              <button onClick={() => setOpen(false)}>关闭</button>
            </div>
          )}
        </div>
      );
    }

    render(<Dialog />);

    const a = screen.getByTestId("trigger-a");
    await user.click(a);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByText("关闭"));
    expect(document.activeElement).toBe(a);

    // 第二次由另一个按钮打开：必须还给它，而不是沿用第一次的还原点
    const b = screen.getByTestId("trigger-b");
    await user.click(b);
    await user.click(screen.getByText("关闭"));
    expect(document.activeElement).toBe(b);
  });
});
