// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextMenuHost, openContextMenu } from "../components/ContextMenu";

afterEach(cleanup);

const openMenu = async () => {
  render(<ContextMenuHost />);
  // 必须在 act 内触发 store 更新，否则 render 之外的 setState 不会同步刷新
  await act(async () => {
    openContextMenu(100, 100, [
      { id: "edit", label: "编辑", onSelect: vi.fn() },
      { id: "delete", label: "删除", danger: true, onSelect: vi.fn() },
    ]);
  });
};

describe("ContextMenu 键盘行为", () => {
  it("Tab 关闭菜单，焦点不留在被遮挡的界面上", async () => {
    // 回归用例：菜单不是焦点陷阱，Tab 若放行会把焦点送到背后的界面，
    // 键盘用户看不到当前位置。约定 Tab 直接关闭菜单。
    const user = userEvent.setup();
    await openMenu();

    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.tab();

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("方向键在菜单项之间循环", async () => {
    const user = userEvent.setup();
    await openMenu();

    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[1]);

    // 末尾再按下回到第一项
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[0]);
  });

  it("Escape 关闭菜单", async () => {
    const user = userEvent.setup();
    await openMenu();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
