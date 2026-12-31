// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, ShortcutButton, ShortcutGroup } from "../types/config";

/**
 * GroupPanel 交互测试：按钮渲染、搜索过滤、编辑模式下的新增/重命名/复制粘贴、
 * 容量已满提示、右键菜单触发与占位格行为。
 */

import { GroupPanel } from "../components/GroupPanel";
import { useContextMenu } from "../components/ContextMenu";
import { createPlaceholder } from "../types/config";
import { useConfigStore } from "../store/configStore";

const button = (id: string, label: string, over: Partial<ShortcutButton> = {}): ShortcutButton => ({
  id,
  label,
  kind: "url",
  target: "https://example.com/",
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
  ...over,
});

const group = (id: string, buttons: ShortcutButton[], columns = 1): ShortcutGroup => ({
  id,
  title: id,
  columns,
  buttons,
});

const configOf = (groups: ShortcutGroup[]): AppConfig => ({
  version: 1,
  designer: "Tester",
  groups,
  migrations: [],
});

const reset = (config: AppConfig) => {
  useConfigStore.setState({ config, clipboard: null, loaded: true, saveState: "idle" });
};

const renderPanel = (
  g: ShortcutGroup,
  over: Partial<React.ComponentProps<typeof GroupPanel>> = {},
) => {
  const props = {
    group: g,
    tone: 0,
    query: "",
    editing: false,
    onLaunch: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    addButtonTo: vi.fn(),
    onNotify: vi.fn(),
    ...over,
  };
  render(<GroupPanel {...props} />);
  return props;
};

beforeEach(() => {
  reset(configOf([group("g1", [button("b1", "文档站")])]));
  useContextMenu.setState({ open: false, x: 0, y: 0, items: [] });
});

afterEach(cleanup);

describe("GroupPanel 渲染与启动", () => {
  it("渲染按钮与分组标题、计数", () => {
    renderPanel(group("g1", [button("b1", "文档站")]));

    expect(screen.getByRole("region", { name: "g1" })).toBeInTheDocument();
    expect(screen.getByText("文档站")).toBeInTheDocument();
    expect(screen.getByText("1/10")).toBeInTheDocument();
  });

  it("非编辑模式点击按钮直接 onLaunch", () => {
    const props = renderPanel(group("g1", [button("b1", "文档站")]));

    fireEvent.click(screen.getByRole("button", { name: "文档站" }));
    expect(props.onLaunch).toHaveBeenCalledTimes(1);
    expect(props.onEdit).not.toHaveBeenCalled();
  });

  it("编辑模式点击按钮走 onEdit 而不是 onLaunch", () => {
    const props = renderPanel(group("g1", [button("b1", "文档站")]), { editing: true });

    fireEvent.click(screen.getByRole("button", { name: "文档站" }));
    expect(props.onEdit).toHaveBeenCalledTimes(1);
    expect(props.onLaunch).not.toHaveBeenCalled();
  });

  it("非编辑模式点击空白格不触发新增", () => {
    const props = renderPanel(group("g1", []));
    const blank = document.querySelector(".shortcut-blank");
    expect(blank).not.toBeNull();
    if (blank) fireEvent.click(blank);
    expect(props.addButtonTo).not.toHaveBeenCalled();
  });

  it("非编辑模式双击空白格直接触发新增（打开该空位的新增抽屉）", () => {
    const props = renderPanel(group("g1", []));
    const blank = document.querySelector(".shortcut-blank")!;
    expect(blank).not.toBeNull();
    fireEvent.doubleClick(blank);
    expect(props.addButtonTo).toHaveBeenCalledWith("g1", undefined);
  });

  it("编辑模式双击空白格不会误走非编辑路径，点击仍正常新增", () => {
    const props = renderPanel(group("g1", []), { editing: true });
    const blank = document.querySelector(".shortcut-blank.fillable")!;
    fireEvent.doubleClick(blank);
    expect(props.addButtonTo).not.toHaveBeenCalled();
    fireEvent.click(blank);
    expect(props.addButtonTo).toHaveBeenCalledWith("g1", undefined);
  });

  it("非编辑模式双击占位空白格把占位 id 传给 addButtonTo", () => {
    const full = group(
      "g1",
      [
        ...Array.from({ length: 9 }, (_, i) => button(`b${i}`, `按钮${i}`)),
        createPlaceholder("ph1"),
      ],
      1,
    );
    const props = renderPanel(full);
    const blank = document.querySelector(".shortcut-blank")!;
    fireEvent.doubleClick(blank);
    expect(props.addButtonTo).toHaveBeenCalledWith("g1", "ph1");
  });

  it("编辑模式点击空白格调 addButtonTo", () => {
    const props = renderPanel(group("g1", []), { editing: true });

    fireEvent.click(document.querySelector(".shortcut-blank.fillable")!);
    expect(props.addButtonTo).toHaveBeenCalledWith("g1", undefined);
  });
});

describe("GroupPanel 搜索", () => {
  it("按名称过滤，不匹配时显示「没有匹配的按钮」", () => {
    const g = group("g1", [button("b1", "文档站"), button("b2", "Jira")]);
    renderPanel(g, { query: "jira" });
    expect(screen.getByText("Jira")).toBeInTheDocument();
    expect(screen.queryByText("文档站")).not.toBeInTheDocument();

    cleanup();
    renderPanel(g, { query: "不存在的关键字" });
    expect(screen.getByText("没有匹配的按钮")).toBeInTheDocument();
  });

  it("按目标路径匹配按钮", () => {
    const g = group("g1", [
      button("b1", "文档站", { target: "https://docs.example.com" }),
      button("b2", "Jira", { target: "https://jira.example.com" }),
    ]);
    renderPanel(g, { query: "jira" });
    expect(screen.getByText("Jira")).toBeInTheDocument();
    expect(screen.queryByText("文档站")).not.toBeInTheDocument();
    // 搜索态不渲染空白格，避免结果被空位稀释
    expect(document.querySelector(".shortcut-blank")).toBeNull();
  });

  it("搜索命中备注与超级按钮成员目标", () => {
    const g = group("g1", [
      button("b1", "按钮一", { note: "部署脚本" }),
      button("b2", "超级", {
        kind: "multi",
        target: "",
        items: [{ kind: "url", target: "https://inner.example.com", args: [] }],
      }),
    ]);
    const { rerender } = render(
      <GroupPanel
        group={g}
        tone={0}
        query="部署"
        editing={false}
        onLaunch={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        addButtonTo={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(screen.getByText("按钮一")).toBeInTheDocument();
    expect(screen.queryByText("超级")).not.toBeInTheDocument();

    rerender(
      <GroupPanel
        group={g}
        tone={0}
        query="inner"
        editing={false}
        onLaunch={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        addButtonTo={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    expect(screen.getByText("超级")).toBeInTheDocument();
  });
});

describe("GroupPanel 编辑能力", () => {
  it("双击标题进入重命名，Enter 提交调用 renameGroup", () => {
    renderPanel(group("g1", []), { editing: true });

    fireEvent.doubleClick(screen.getByText("g1"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "新标题" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(useConfigStore.getState().config.groups[0]!.title).toBe("新标题");
  });

  it("重命名时 Escape 取消，不改标题", () => {
    renderPanel(group("g1", []), { editing: true });

    fireEvent.doubleClick(screen.getByText("g1"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "新标题" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(useConfigStore.getState().config.groups[0]!.title).toBe("g1");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("非编辑模式下双击标题不进入重命名", () => {
    renderPanel(group("g1", []), { editing: false });
    fireEvent.doubleClick(screen.getByText("g1"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("占位格不计入真实按钮数，点击回填时把占位 id 传给 addButtonTo", () => {
    const full = group(
      "g1",
      [
        ...Array.from({ length: 9 }, (_, i) => button(`b${i}`, `按钮${i}`)),
        createPlaceholder("ph1"),
      ],
      1,
    );
    const props = renderPanel(full, { editing: true });

    expect(screen.getByText("9/10")).toBeInTheDocument();
    fireEvent.click(
      screen
        .getByRole("button", { name: "按钮0" })
        .closest("section")!
        .querySelector(".shortcut-blank.fillable")!,
    );
    expect(props.addButtonTo).toHaveBeenCalledWith("g1", "ph1");
  });

  it("编辑模式下右键按钮弹出菜单，包含编辑/复制/粘贴/删除", () => {
    renderPanel(group("g1", [button("b1", "文档站")]), { editing: true });

    fireEvent.contextMenu(screen.getByRole("button", { name: "文档站" }));
    const items = useContextMenu.getState().items;
    expect(items.map((i) => i.id)).toEqual(["edit", "copy", "paste", "delete"]);
    // 剪贴板为空时「粘贴到此」禁用
    expect(items.find((i) => i.id === "paste")?.disabled).toBe(true);
  });

  it("复制后剪贴板有内容并提示，粘贴可用", () => {
    const props = renderPanel(group("g1", [button("b1", "文档站")]), { editing: true });

    fireEvent.contextMenu(screen.getByRole("button", { name: "文档站" }));
    const copy = useContextMenu.getState().items.find((i) => i.id === "copy")!;
    act(() => copy.onSelect());

    expect(useConfigStore.getState().clipboard?.label).toBe("文档站");
    expect(props.onNotify).toHaveBeenCalledWith("info", "已复制「文档站」");

    fireEvent.contextMenu(screen.getByRole("button", { name: "文档站" }));
    expect(useContextMenu.getState().items.find((i) => i.id === "paste")?.disabled).toBe(false);
  });

  it("粘贴到此调用 pasteButton，成功时新增按钮", () => {
    const g1 = group("g1", [button("b1", "文档站")]);
    const g2 = group("g2", [button("b2", "目标按钮")]);
    reset(configOf([g1, g2]));
    renderPanel(g1, { editing: true });

    fireEvent.contextMenu(screen.getByRole("button", { name: "文档站" }));
    act(() =>
      useContextMenu
        .getState()
        .items.find((i) => i.id === "copy")!
        .onSelect(),
    );
    expect(useConfigStore.getState().clipboard?.label).toBe("文档站");

    cleanup();
    renderPanel(useConfigStore.getState().config.groups[1]!, { editing: true });
    fireEvent.contextMenu(screen.getByRole("button", { name: "目标按钮" }));
    const menu = useContextMenu.getState().items.find((i) => i.id === "paste")!;
    expect(menu.disabled).toBe(false);
    act(() => menu.onSelect());

    const buttons = useConfigStore.getState().config.groups[1]!.buttons;
    expect(buttons.some((b) => b.label === "文档站")).toBe(true);
  });

  it("非编辑模式右键按钮不弹菜单", () => {
    renderPanel(group("g1", [button("b1", "文档站")]), { editing: false });

    fireEvent.contextMenu(screen.getByRole("button", { name: "文档站" }));
    expect(useContextMenu.getState().items).toHaveLength(0);
  });

  it("编辑模式右键空白占位格弹出新增/粘贴菜单", () => {
    // 尾部补齐的空白格没有右键菜单，只有删除按钮后留下的占位格才有
    const props = renderPanel(group("g1", [createPlaceholder("ph1")]), { editing: true });

    fireEvent.contextMenu(document.querySelector(".shortcut-blank.fillable")!);
    const ids = useContextMenu.getState().items.map((i) => i.id);
    expect(ids).toEqual(["add", "paste"]);

    act(() =>
      useContextMenu
        .getState()
        .items.find((i) => i.id === "add")!
        .onSelect(),
    );
    expect(props.addButtonTo).toHaveBeenCalledWith("g1", "ph1");
  });
});
