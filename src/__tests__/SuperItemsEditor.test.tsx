// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SuperItemsEditor,
  fromDraft,
  newItemDraft,
  toDraft,
  type ItemDraft,
} from "../components/SuperItemsEditor";
import { MAX_MULTI_GAP_MS, MAX_MULTI_ITEMS, MAX_TARGET_LEN } from "../types/config";

/**
 * SuperItemsEditor：超级按钮成员行的编辑、类型切换、浏览按钮启用状态、
 * 启动间隔输入与上限提示。onChange 用真实状态更新驱动重渲染。
 */

afterEach(cleanup);

const draft = (over: Partial<ItemDraft> = {}): ItemDraft => ({
  ...newItemDraft(),
  ...over,
});

const renderEditor = (items: ItemDraft[], gapMs = 0) => {
  const onChange = vi.fn();
  const onPickItem = vi.fn();
  const onGapChange = vi.fn();
  render(
    <SuperItemsEditor
      items={items}
      onChange={(updater) => onChange(updater(items))}
      onPickItem={onPickItem}
      gapMs={gapMs}
      onGapChange={onGapChange}
    />,
  );
  return { onChange, onPickItem, onGapChange };
};

describe("SuperItemsEditor", () => {
  it("渲染每一行并显示序号", () => {
    renderEditor([draft({ target: "https://a.com" }), draft({ target: "https://b.com" })]);
    expect(screen.getAllByPlaceholderText("https://example.com")).toHaveLength(2);
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("「添加一个目标」追加一行新草稿", () => {
    const { onChange } = renderEditor([draft({ target: "https://a.com" })]);
    fireEvent.click(screen.getByRole("button", { name: /添加一个目标/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]![0];
    expect(next).toHaveLength(2);
    expect(next[1].kind).toBe("url");
    expect(next[1].target).toBe("");
  });

  it("达到成员上限后添加按钮禁用并显示「已达上限」", () => {
    const items = Array.from({ length: MAX_MULTI_ITEMS }, () => draft());
    renderEditor(items);
    const btn = screen.getByRole("button", { name: `已达上限（${MAX_MULTI_ITEMS} 个）` });
    expect(btn).toBeDisabled();
  });

  it("输入目标内容触发 onChange 更新对应行", () => {
    const { onChange } = renderEditor([draft()]);
    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "https://x.com" },
    });
    const next = onChange.mock.calls[0]![0];
    expect(next[0].target).toBe("https://x.com");
  });

  it("切换到 app 类型后显示启动参数与工作目录输入", () => {
    const { onChange } = renderEditor([draft()]);
    const appBtn = screen.getByTitle("电脑应用");
    fireEvent.click(appBtn);
    const next = onChange.mock.calls[0]![0];
    expect(next[0].kind).toBe("app");
  });

  it("app 类型的行渲染启动参数与工作目录输入", () => {
    renderEditor([draft({ kind: "app", target: "C:\\App\\a.exe" })]);
    expect(screen.getByPlaceholderText(/启动参数/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("工作目录（可选）")).toBeInTheDocument();
  });

  it("url 类型行的浏览按钮禁用，其他类型可用并回传 uid", () => {
    const { onPickItem } = renderEditor([
      draft({ kind: "url" }),
      draft({ kind: "dir", target: "D:\\X" }),
    ]);
    const pickButtons = screen.getAllByTitle(/浏览/);
    expect(pickButtons[0]).toBeDisabled();
    expect(pickButtons[1]).not.toBeDisabled();

    fireEvent.click(pickButtons[1]!);
    expect(onPickItem).toHaveBeenCalledTimes(1);
  });

  it("移除按钮删除对应行", () => {
    const { onChange } = renderEditor([draft(), draft()]);
    fireEvent.click(screen.getAllByTitle("移除该目标")[0]!);
    const next = onChange.mock.calls[0]![0];
    expect(next).toHaveLength(1);
  });

  it("启动间隔输入回传数值；非法输入按 0 处理", () => {
    const { onGapChange } = renderEditor([draft()], 0);
    const input = screen.getByRole("spinbutton");

    fireEvent.change(input, { target: { value: "500" } });
    expect(onGapChange).toHaveBeenLastCalledWith(500);

    fireEvent.change(input, { target: { value: "" } });
    expect(onGapChange).toHaveBeenLastCalledWith(0);
  });

  it("启动间隔提示随值变化", () => {
    renderEditor([draft()], 1000);
    expect(screen.getByText(/按顺序启动，每个间隔 1000 毫秒/)).toBeInTheDocument();
  });

  it("间隔为 0 时提示同时启动", () => {
    renderEditor([draft()], 0);
    expect(screen.getByText(/0 表示同时启动/)).toBeInTheDocument();
  });

  it("间隔超过上限时钳制到 MAX_MULTI_GAP_MS", () => {
    const { onGapChange } = renderEditor([draft()], 0);
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: String(MAX_MULTI_GAP_MS + 1) },
    });
    expect(onGapChange).toHaveBeenLastCalledWith(MAX_MULTI_GAP_MS);
  });

  it("成员目标输入框限制最大长度，防止超长粘贴绕过校验", () => {
    renderEditor([draft({ kind: "app", target: "C:\\App\\a.exe" })]);
    const targetInput = screen.getByPlaceholderText("C:\\Program Files\\App\\app.exe");
    expect(targetInput).toHaveAttribute("maxlength", String(MAX_TARGET_LEN * 2));
    // 启动参数输入同样设上限，避免保存成功、点击时才被后端拒绝
    const argsInput = screen.getByPlaceholderText(/启动参数/);
    expect(argsInput).toHaveAttribute("maxlength");
  });
});

describe("fromDraft / toDraft", () => {
  it("toDraft 回显 args 为文本", () => {
    const d = toDraft({ kind: "app", target: "a.exe", args: ["--x", "1"], workDir: "C:\\w" });
    expect(d.argsText).toBe("--x 1");
    expect(d.workDir).toBe("C:\\w");
    expect(typeof d.uid).toBe("string");
  });

  it("fromDraft 只对 app 保留 args 与 workDir", () => {
    const app = fromDraft({
      kind: "app",
      target: " a.exe ",
      args: [],
      argsText: "--x",
      workDir: " C:\\w ",
    });
    expect(app).toEqual({ kind: "app", target: "a.exe", args: ["--x"], workDir: "C:\\w" });

    const url = fromDraft({
      kind: "url",
      target: " https://a.com ",
      args: [],
      argsText: "--x",
      workDir: "C:\\w",
    });
    expect(url).toEqual({ kind: "url", target: "https://a.com", args: [], workDir: undefined });
  });
});
