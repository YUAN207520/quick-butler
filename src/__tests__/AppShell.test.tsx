// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, ShortcutButton, ShortcutGroup } from "../types/config";

/**
 * AppShell 交互测试：编辑模式切换（工具栏按钮与开关文案）、搜索过滤、
 * 新增按钮入口与抽屉联动、工具栏的导入导出/软件路径/关于入口。
 * 依赖 Tauri 的模块（Titlebar/AboutDialog/ipc/update）整体 mock。
 */

const mocks = vi.hoisted(() => ({
  openAppFolder: vi.fn(),
  getAutostart: vi.fn(),
  setAutostart: vi.fn(),
  openLogDir: vi.fn(),
  probeForUpdate: vi.fn(),
  readLastCheck: vi.fn(),
  writeLastCheck: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  openAppFolder: mocks.openAppFolder,
  getAutostart: mocks.getAutostart,
  setAutostart: mocks.setAutostart,
  openLogDir: mocks.openLogDir,
  launchTarget: vi.fn(),
  launchMultiTargets: vi.fn(),
  probeTarget: vi.fn(),
  showMainWindow: vi.fn(),
  logFrontendError: vi.fn(),
}));

vi.mock("../lib/update", () => ({
  CURRENT_VERSION: "1.0.15",
  checkForUpdate: vi.fn(),
  disposeNativeUpdate: vi.fn(),
  downloadAndInstall: vi.fn(),
  retryNativeUpdate: vi.fn(),
  releasesPageUrl: "https://example.com/releases",
  repoUrl: "https://example.com",
  BACKGROUND_CHECK_INTERVAL_MS: 24 * 60 * 60 * 1000,
  FAILED_CHECK_RETRY_MS: 30 * 60 * 1000,
  firstCheckDelayMs: () => 0,
  probeForUpdate: mocks.probeForUpdate,
  readLastCheck: mocks.readLastCheck,
  writeLastCheck: mocks.writeLastCheck,
  msUntilNextCheck: () => 1,
}));

vi.mock("../components/Titlebar", () => ({ Titlebar: () => null }));
vi.mock("../components/AboutDialog", () => ({
  AboutDialog: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="关于">
      <button onClick={onClose}>关闭关于</button>
    </div>
  ),
}));

import { AppShell, type NewButtonTarget } from "../components/AppShell";
import { useConfigStore, useEditStore, useSearchStore } from "../store/configStore";

const button = (id: string, label: string, target = "https://example.com/"): ShortcutButton => ({
  id,
  label,
  kind: "url",
  target,
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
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
  useEditStore.setState({
    editing: false,
    editingButtonId: null,
    editingGroupId: null,
  });
  useSearchStore.setState({ query: "" });
};

const renderShell = (overProps: Record<string, unknown> = {}) => {
  const props = {
    onLaunch: vi.fn(),
    onDelete: vi.fn(),
    onNotify: vi.fn(),
    onExport: vi.fn(),
    onImport: vi.fn(),
    newButtonGroup: null,
    setNewButtonGroup: vi.fn(),
    ...overProps,
  };
  render(<AppShell {...props} />);
  return props;
};

beforeEach(() => {
  mocks.openAppFolder.mockReset().mockResolvedValue({ ok: true, message: "" });
  mocks.getAutostart.mockReset().mockResolvedValue(false);
  mocks.setAutostart.mockReset().mockResolvedValue({ ok: true, message: "已开启开机自启动" });
  mocks.probeForUpdate.mockReset().mockResolvedValue({ reached: false, latest: null });
  mocks.readLastCheck.mockReset().mockReturnValue(null);
  mocks.writeLastCheck.mockReset();
  reset(configOf([group("g1", [button("b1", "文档站", "https://docs.example.com")])]));
});

afterEach(cleanup);

describe("AppShell 编辑模式与工具栏", () => {
  it("非编辑模式下工具栏只显示「编辑模式」，不显示导入导出", () => {
    renderShell();

    expect(screen.getByRole("button", { name: /编辑模式/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导入/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导出/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /开机自启/ })).not.toBeInTheDocument();
  });

  it("进入编辑模式后出现导入/导出/开机自启/软件路径，按钮文案变为「完成编辑」", async () => {
    renderShell();

    fireEvent.click(screen.getByRole("button", { name: /编辑模式/ }));

    expect(useEditStore.getState().editing).toBe(true);
    expect(screen.getByRole("button", { name: /完成编辑/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /导入/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /导出/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /开机自启/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /软件路径/ })).toBeInTheDocument();
    // 进入编辑态会查询自启状态
    expect(mocks.getAutostart).toHaveBeenCalledTimes(1);
  });

  it("退出编辑模式会收起抽屉与右键菜单", async () => {
    useEditStore.setState({ editing: true, editingButtonId: "b1", editingGroupId: "g1" });
    renderShell();

    fireEvent.click(screen.getByRole("button", { name: /完成编辑/ }));

    expect(useEditStore.getState().editing).toBe(false);
    expect(useEditStore.getState().editingButtonId).toBeNull();
  });

  it("点击「导入」/「导出」回调对应 props", () => {
    useEditStore.setState({ editing: true });
    const props = renderShell();

    fireEvent.click(screen.getByRole("button", { name: /导入/ }));
    fireEvent.click(screen.getByRole("button", { name: /导出/ }));

    expect(props.onImport).toHaveBeenCalledTimes(1);
    expect(props.onExport).toHaveBeenCalledTimes(1);
  });

  it("点击「软件路径」调用 openAppFolder；失败时通过 onNotify 报错", async () => {
    useEditStore.setState({ editing: true });
    mocks.openAppFolder.mockResolvedValue({ ok: false, message: "文件夹不存在" });
    const props = renderShell();

    fireEvent.click(screen.getByRole("button", { name: /软件路径/ }));

    await waitFor(() => expect(props.onNotify).toHaveBeenCalledWith("error", "文件夹不存在"));
  });

  it("切换开机自启调用 setAutostart 并提示成功", async () => {
    useEditStore.setState({ editing: true });
    renderShell();
    await waitFor(() => expect(mocks.getAutostart).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /开机自启/ }));

    await waitFor(() => expect(mocks.setAutostart).toHaveBeenCalledWith(true));
  });

  it("点击「关于」打开发起对话框并关闭提示红点", async () => {
    renderShell();

    fireEvent.click(screen.getByRole("button", { name: /关于/ }));
    expect(await screen.findByRole("dialog", { name: "关于" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭关于" }));
    expect(screen.queryByRole("dialog", { name: "关于" })).not.toBeInTheDocument();
  });
});

describe("AppShell 搜索与抽屉", () => {
  it("搜索框输入后按名称过滤按钮", async () => {
    reset(
      configOf([
        group("g1", [
          button("b1", "文档站", "https://docs.example.com"),
          button("b2", "Jira", "https://jira.example.com"),
        ]),
      ]),
    );
    renderShell();

    const input = screen.getByLabelText("搜索按钮名称、目标路径");
    fireEvent.change(input, { target: { value: "Jira" } });

    expect(useSearchStore.getState().query).toBe("Jira");
    await waitFor(() => expect(screen.queryByText("文档站")).not.toBeInTheDocument());
    expect(screen.getByText("Jira")).toBeInTheDocument();
  });

  it("newButtonGroup 非空时打开新建按钮抽屉", () => {
    const target = { groupId: "g1" };
    renderShell({ newButtonGroup: target });

    expect(screen.getByRole("dialog", { name: "新增按钮" })).toBeInTheDocument();
  });

  it("编辑已有按钮时打开编辑抽屉并回填", () => {
    useEditStore.setState({
      editing: true,
      editingButtonId: "b1",
      editingGroupId: "g1",
    });
    renderShell();

    expect(screen.getByRole("dialog", { name: "编辑按钮" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("文档站")).toBeInTheDocument();
  });

  it("加载完成前显示加载提示而不是空分组网格", () => {
    reset(configOf([group("g1", [])]));
    useConfigStore.setState({ loaded: false });
    renderShell();

    expect(screen.getByText("正在加载配置…")).toBeInTheDocument();
  });
});

describe("AppShell 非编辑模式双击空白格（不进入编辑模式）", () => {
  it("双击空白格只打开新增抽屉，不切换编辑模式", () => {
    const setNewButtonGroup = vi.fn();
    renderShell({ setNewButtonGroup });

    const blank = document.querySelector(".shortcut-blank")!;
    expect(blank).not.toBeNull();
    fireEvent.doubleClick(blank);

    // 关键：不进入编辑模式，避免整张网格重渲染
    expect(useEditStore.getState().editing).toBe(false);
    expect(setNewButtonGroup).toHaveBeenCalledWith({ groupId: "g1", slotId: undefined });
  });

  it("非编辑模式打开新增抽屉时工具栏仍不显示编辑态四项", () => {
    const setNewButtonGroup = vi.fn();
    renderShell({ setNewButtonGroup });

    fireEvent.doubleClick(document.querySelector(".shortcut-blank")!);

    expect(screen.queryByRole("button", { name: /导入/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导出/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /开机自启/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /软件路径/ })).not.toBeInTheDocument();
  });
});

describe("AppShell 双击空白格完整链路（stateful 父组件）", () => {
  /** 复刻 App.tsx 的 newButtonGroup 状态管理 */
  function StatefulShell() {
    const [target, setTarget] = useState<NewButtonTarget | null>(null);
    return (
      <AppShell
        onLaunch={vi.fn()}
        onDelete={vi.fn()}
        onNotify={vi.fn()}
        onExport={vi.fn()}
        onImport={vi.fn()}
        newButtonGroup={target}
        setNewButtonGroup={setTarget}
      />
    );
  }

  it("非编辑模式双击空白格 → 填写并添加 → 抽屉关闭、仍停在非编辑模式", async () => {
    reset(configOf([group("g1", [])]));
    render(<StatefulShell />);

    expect(useEditStore.getState().editing).toBe(false);
    fireEvent.doubleClick(document.querySelector(".shortcut-blank")!);
    expect(useEditStore.getState().editing).toBe(false);
    expect(screen.getByRole("dialog", { name: "新增按钮" })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/QFile/), { target: { value: "新按钮" } });
    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "https://new.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新增按钮" })).not.toBeInTheDocument(),
    );
    expect(screen.getByText("新按钮")).toBeInTheDocument();
    expect(useEditStore.getState().editing).toBe(false);
  });

  it("非编辑模式双击空白格 → 取消 → 抽屉关闭、仍停在非编辑模式", async () => {
    reset(configOf([group("g1", [])]));
    render(<StatefulShell />);

    fireEvent.doubleClick(document.querySelector(".shortcut-blank")!);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新增按钮" })).not.toBeInTheDocument(),
    );
    expect(useEditStore.getState().editing).toBe(false);
  });

  it("手动进入编辑模式后点击空白格添加，添加动作不会退出编辑模式", async () => {
    reset(configOf([group("g1", [])]));
    render(<StatefulShell />);

    fireEvent.click(screen.getByRole("button", { name: /编辑模式/ }));
    expect(useEditStore.getState().editing).toBe(true);

    fireEvent.click(document.querySelector(".shortcut-blank.fillable")!);
    fireEvent.change(screen.getByPlaceholderText(/QFile/), { target: { value: "手动按钮" } });
    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "https://manual.example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新增按钮" })).not.toBeInTheDocument(),
    );
    // 手动进入的编辑态：添加后仍留在编辑模式
    expect(useEditStore.getState().editing).toBe(true);
  });

  it("手动编辑模式取消新增也不会退出编辑模式", async () => {
    reset(configOf([group("g1", [])]));
    render(<StatefulShell />);

    fireEvent.click(screen.getByRole("button", { name: /编辑模式/ }));
    fireEvent.click(document.querySelector(".shortcut-blank.fillable")!);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新增按钮" })).not.toBeInTheDocument(),
    );
    expect(useEditStore.getState().editing).toBe(true);
  });
});
