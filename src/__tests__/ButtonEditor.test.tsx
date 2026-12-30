// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, ShortcutButton, ShortcutGroup } from "../types/config";

/**
 * ButtonEditor 交互测试：新建/编辑的提交路径、表单校验、关闭确认、
 * 删除、测试启动与校验（probe）。IPC 与确认框全部 mock。
 */

const mocks = vi.hoisted(() => ({
  probeTarget: vi.fn(),
  launchTarget: vi.fn(),
  launchMultiTargets: vi.fn(),
  confirmDialog: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  probeTarget: mocks.probeTarget,
  launchTarget: mocks.launchTarget,
  launchMultiTargets: mocks.launchMultiTargets,
}));

vi.mock("../components/ConfirmDialog", () => ({
  confirmDialog: mocks.confirmDialog,
  isConfirmOpen: () => false,
  ConfirmDialog: () => null,
}));

import { ButtonEditor } from "../components/ButtonEditor";
import { useConfigStore } from "../store/configStore";

const button = (over: Partial<ShortcutButton> = {}): ShortcutButton => ({
  id: "b1",
  label: "现有按钮",
  kind: "url",
  target: "https://example.com",
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
  ...over,
});

const group = (id: string, buttons: ShortcutButton[]): ShortcutGroup => ({
  id,
  title: id,
  columns: 2,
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

const state = () => useConfigStore.getState();

const renderEditor = (props: Partial<React.ComponentProps<typeof ButtonEditor>> = {}) => {
  const onClose = vi.fn();
  const onNotify = vi.fn();
  render(
    <ButtonEditor mode="create" groupId="g1" onClose={onClose} onNotify={onNotify} {...props} />,
  );
  return { onClose, onNotify };
};

beforeEach(() => {
  mocks.probeTarget.mockReset().mockResolvedValue({ ok: true, message: "链接格式有效" });
  mocks.launchTarget.mockReset().mockResolvedValue({ ok: true, message: "已打开" });
  mocks.launchMultiTargets.mockReset().mockResolvedValue([]);
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
  reset(configOf([group("g1", [])]));
});

afterEach(cleanup);

describe("ButtonEditor 新建", () => {
  it("未填名称时点击「添加」给出错误提示且不关闭", () => {
    const { onClose, onNotify } = renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(onNotify).toHaveBeenCalledWith("error", "请填写按钮名称");
    expect(onClose).not.toHaveBeenCalled();
    expect(state().config.groups[0]!.buttons).toHaveLength(0);
  });

  it("填好名称与目标后「添加」写入配置并关闭", () => {
    const { onClose, onNotify } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText(/QFile/), {
      target: { value: "文档站" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "https://docs.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    const buttons = state().config.groups[0]!.buttons;
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({
      label: "文档站",
      kind: "url",
      target: "https://docs.example.com",
    });
    expect(onNotify).toHaveBeenCalledWith("success", "已新增「文档站」");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("切换到电脑应用类型后显示启动参数与工作目录输入", () => {
    renderEditor();

    expect(screen.queryByPlaceholderText(/--profile/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /电脑应用/ }));

    expect(screen.getByPlaceholderText(/--profile/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("C:\\\\Projects")).toBeInTheDocument();
  });

  it("工作目录过长时保存被拦下并提示", () => {
    const { onClose, onNotify } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText(/QFile/), {
      target: { value: "应用" },
    });
    fireEvent.click(screen.getByRole("button", { name: /电脑应用/ }));
    fireEvent.change(screen.getByPlaceholderText("C:\\Program Files\\App\\app.exe"), {
      target: { value: "C:\\App\\a.exe" },
    });
    fireEvent.change(screen.getByPlaceholderText("C:\\\\Projects"), {
      target: { value: "x".repeat(1025) },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(onNotify).toHaveBeenCalledWith("error", expect.stringContaining("工作目录"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("点击「校验」调用 probeTarget 并显示结果", async () => {
    renderEditor();

    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "https://example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "校验" }));

    expect(mocks.probeTarget).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/✓/)).toHaveTextContent("链接格式有效");
  });

  it("「立即测试打开」调用 launchTarget 并转发结果", async () => {
    const { onNotify } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "https://example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /立即测试打开/ }));

    await waitFor(() => expect(mocks.launchTarget).toHaveBeenCalledTimes(1));
    expect(onNotify).toHaveBeenCalledWith("success", "已打开");
  });

  it("未填写目标时「立即测试打开」按钮禁用", () => {
    renderEditor();
    expect(screen.getByRole("button", { name: /立即测试打开/ })).toBeDisabled();
  });

  it("没有改动时关闭直接回调 onClose，不弹确认框", async () => {
    const { onClose } = renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it("有未保存改动时关闭需要确认；取消则保留抽屉", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    const { onClose } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText(/QFile/), {
      target: { value: "改了名字" },
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape 走统一的关闭确认流程", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    const user = userEvent.setup();
    const { onClose } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText(/QFile/), {
      target: { value: "改了名字" },
    });
    await user.keyboard("{Escape}");

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ButtonEditor 编辑", () => {
  it("已有按钮回填表单，修改后「保存」走 updateButton", () => {
    reset(configOf([group("g1", [button()])]));
    const { onClose } = renderEditor({ mode: "edit", button: button() });

    const labelInput = screen.getByDisplayValue("现有按钮");
    fireEvent.change(labelInput, { target: { value: "改过的按钮" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(state().config.groups[0]!.buttons[0]!.label).toBe("改过的按钮");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("编辑超级按钮时不提供降级到普通类型的选项", () => {
    const multi = button({
      id: "m1",
      label: "超级",
      kind: "multi",
      target: "",
      accent: "rainbow",
      items: [{ kind: "url", target: "https://a.com", args: [] }],
    });
    reset(configOf([group("g1", [multi])]));
    renderEditor({ mode: "edit", button: multi });

    // kind-picker 只应有一个选项（超级按钮）：不允许降级成普通类型
    const kindOptions = document.querySelectorAll(".kind-picker .kind-option");
    expect(kindOptions).toHaveLength(1);
    expect(kindOptions[0]).toHaveTextContent("超级按钮");
  });

  it("超级按钮没有任何已填目标时保存被拒绝", () => {
    const multi = button({
      id: "m1",
      label: "超级",
      kind: "multi",
      target: "",
      accent: "rainbow",
      items: [],
    });
    reset(configOf([group("g1", [multi])]));
    const { onNotify, onClose } = renderEditor({ mode: "edit", button: multi });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onNotify).toHaveBeenCalledWith("error", "超级按钮至少需要一个已填写目标");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("删除按钮需经过确认框，确认后调用 removeButton", async () => {
    reset(configOf([group("g1", [button()])]));
    const { onClose } = renderEditor({ mode: "edit", button: button() });

    fireEvent.click(screen.getByRole("button", { name: /删除/ }));

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalled());
    await waitFor(() => expect(state().config.groups[0]!.buttons[0]!.placeholder).toBe(true));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
