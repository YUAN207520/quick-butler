// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ConfirmDialog, confirmDialog, isConfirmOpen } from "../components/ConfirmDialog";

/** ConfirmDialog：自绘确认框的打开/确认/取消与 Escape 关闭。 */

afterEach(cleanup);

/** 打开确认框：store 更新必须在 act 内，否则组件不会同步刷新 */
const open = (message = "确定删除？", detail?: string): Promise<boolean> => {
  render(<ConfirmDialog />);
  let pending!: Promise<boolean>;
  act(() => {
    pending = confirmDialog(message, detail);
  });
  return pending;
};

describe("ConfirmDialog", () => {
  it("打开后显示消息与详情，点击「确定」返回 true", async () => {
    const pending = open("确定删除？", "删除后不可恢复");
    expect(isConfirmOpen()).toBe(true);
    expect(screen.getByText("确定删除？")).toBeInTheDocument();
    expect(screen.getByText("删除后不可恢复")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await expect(pending).resolves.toBe(true);
    expect(isConfirmOpen()).toBe(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("点击「取消」返回 false", async () => {
    const pending = open();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await expect(pending).resolves.toBe(false);
  });

  it("没有 detail 时不渲染详情段落", async () => {
    open("仅消息");
    expect(screen.getByText("仅消息")).toBeInTheDocument();
    expect(document.querySelector(".confirm-detail")).toBeNull();
  });

  it("点击遮罩视为取消", async () => {
    const pending = open();
    fireEvent.click(document.querySelector(".confirm-backdrop")!);
    await expect(pending).resolves.toBe(false);
  });

  it("右上角关闭按钮视为取消", async () => {
    const pending = open();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await expect(pending).resolves.toBe(false);
  });

  it("Escape 关闭并返回 false", async () => {
    const user = userEvent.setup();
    const pending = open();
    await user.keyboard("{Escape}");
    await expect(pending).resolves.toBe(false);
  });

  it("再次打开会以取消结束尚未关闭的上一次调用", async () => {
    render(<ConfirmDialog />);
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = confirmDialog("第一次");
      second = confirmDialog("第二次");
    });
    await expect(first).resolves.toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await expect(second).resolves.toBe(true);
  });
});
