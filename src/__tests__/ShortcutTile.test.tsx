// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutTile, BlankTile } from "../components/ShortcutTile";
import { ContextMenuHost } from "../components/ContextMenu";
import type { ShortcutButton } from "../types/config";

afterEach(cleanup);

const makeButton = (over: Partial<ShortcutButton> = {}): ShortcutButton => ({
  id: "b1",
  label: "示例",
  kind: "url",
  target: "https://example.com/",
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
  note: "",
  ...over,
});

const noop = () => {};
const baseProps = {
  groupId: "g1",
  index: 0,
  editing: false,
  sortable: true,
  dragging: false,
  dropTargetIndex: null,
  canPaste: false,
  onLaunch: vi.fn(),
  onEdit: vi.fn(),
  onCopy: vi.fn(),
  onPasteHere: vi.fn(),
  onDelete: vi.fn(),
  onDragStart: noop,
  onDragOver: noop,
  onDragEnd: noop,
};

describe("ShortcutTile 可访问性与键盘激活", () => {
  it("读屏名称包含按钮名，超级按钮额外标注", () => {
    const { rerender } = render(<ShortcutTile {...baseProps} button={makeButton()} />);
    expect(screen.getByRole("button", { name: "示例" })).toBeInTheDocument();

    rerender(<ShortcutTile {...baseProps} button={makeButton({ kind: "multi", items: [] })} />);
    expect(screen.getByRole("button", { name: "示例（超级按钮）" })).toBeInTheDocument();
  });

  it("Enter 与空格都触发启动，编辑模式下改为触发编辑", async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    const onEdit = vi.fn();
    const { rerender } = render(
      <ShortcutTile {...baseProps} button={makeButton()} onLaunch={onLaunch} onEdit={onEdit} />,
    );

    const tile = screen.getByRole("button", { name: "示例" });
    tile.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onLaunch).toHaveBeenCalledTimes(2);
    expect(onEdit).not.toHaveBeenCalled();

    rerender(
      <ShortcutTile
        {...baseProps}
        button={makeButton()}
        editing
        onLaunch={onLaunch}
        onEdit={onEdit}
      />,
    );
    screen.getByRole("button", { name: "示例" }).focus();
    await user.keyboard("{Enter}");
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("输入法组合期间 Enter 不触发启动（避免候选词上屏误启动）", () => {
    const onLaunch = vi.fn();
    render(<ShortcutTile {...baseProps} button={makeButton()} onLaunch={onLaunch} />);
    const tile = screen.getByRole("button", { name: "示例" });
    // fireEvent 可携带 isComposing，userEvent 的 keyboard 无法模拟组合态
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(ev, "isComposing", { value: true });
    tile.dispatchEvent(ev);
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("非编辑模式右键不打开菜单，编辑模式打开", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <ShortcutTile {...baseProps} button={makeButton()} />
        <ContextMenuHost />
      </>,
    );
    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("button", { name: "示例" }),
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    rerender(
      <>
        <ShortcutTile {...baseProps} button={makeButton()} editing />
        <ContextMenuHost />
      </>,
    );
    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getAllByRole("button", { name: "示例" })[0],
    });
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});

describe("BlankTile", () => {
  it("非编辑占位无右键入口时对读屏隐藏", () => {
    const { container } = render(<BlankTile />);
    expect(container.querySelector(".shortcut-blank")).toHaveAttribute("aria-hidden", "true");
  });

  it("有右键入口时不隐藏，保证可交互元素对读屏可见", () => {
    const { container } = render(<BlankTile onContextMenu={noop} />);
    expect(container.querySelector(".shortcut-blank")).not.toHaveAttribute("aria-hidden");
  });

  it("可填充占位是带标题的按钮", () => {
    render(<BlankTile fillable onClick={noop} />);
    expect(screen.getByRole("button", { name: "点击新增按钮 / 右键更多操作" })).toBeInTheDocument();
  });
});
