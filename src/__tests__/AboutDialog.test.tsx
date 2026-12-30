// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AboutDialog：诊断日志入口与更新状态的静态渲染。
 * 更新检查在打开时自动发起，mock 掉 update 模块避免真实网络与状态抖动。
 *
 * 用静态 import + vi.mock 而非 resetModules + 动态 import：
 * 后者在全量覆盖率并行跑时会创建两份 React 实例，偶发 cleanup 失效/超时。
 */

const mocks = vi.hoisted(() => ({
  openLogDir: vi.fn(),
  checkForUpdate: vi.fn(),
  launchTarget: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  launchTarget: mocks.launchTarget,
  openLogDir: mocks.openLogDir,
}));

vi.mock("../lib/update", () => ({
  CURRENT_VERSION: "1.0.15",
  checkForUpdate: mocks.checkForUpdate,
  disposeNativeUpdate: vi.fn().mockResolvedValue(undefined),
  downloadAndInstall: vi.fn(),
  releasesPageUrl: "https://github.com/YUAN207520/quick-butler/releases",
  repoUrl: "https://github.com/YUAN207520/quick-butler",
  retryNativeUpdate: vi.fn(),
}));

import { AboutDialog } from "../components/AboutDialog";

beforeEach(() => {
  mocks.openLogDir.mockReset().mockResolvedValue({ ok: true, message: "" });
  mocks.launchTarget.mockReset().mockResolvedValue({ ok: true, message: "" });
  mocks.checkForUpdate.mockReset().mockResolvedValue({
    available: false,
    latest: "1.0.15",
    current: "1.0.15",
    url: "https://github.com/YUAN207520/quick-butler/releases",
    installable: false,
  });
});

afterEach(cleanup);

const renderDialog = () => {
  const onNotify = vi.fn();
  const onClose = vi.fn();
  render(<AboutDialog onClose={onClose} onNotify={onNotify} />);
  return { onNotify, onClose };
};

describe("AboutDialog", () => {
  it("有「诊断日志」按钮，点击调用 openLogDir", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog", { name: "关于" });
    fireEvent.click(within(dialog).getByRole("button", { name: "诊断日志" }));

    expect(mocks.openLogDir).toHaveBeenCalledTimes(1);
  });

  it("打开日志目录失败时通过 onNotify 报告错误", async () => {
    mocks.openLogDir.mockResolvedValue({ ok: false, message: "打开失败" });
    const { onNotify } = renderDialog();

    const dialog = screen.getByRole("dialog", { name: "关于" });
    fireEvent.click(within(dialog).getByRole("button", { name: "诊断日志" }));
    await vi.waitFor(() => expect(onNotify).toHaveBeenCalled());

    expect(onNotify).toHaveBeenCalledWith("error", "打开失败");
  });

  it("展示版本号并回显「已是最新版本」", async () => {
    renderDialog();
    expect(screen.getByText("版本 1.0.15")).toBeInTheDocument();
    expect(await screen.findByText("已是最新版本")).toBeInTheDocument();
  });

  it("未发现更新时不出现下载入口", async () => {
    renderDialog();
    await screen.findByText("已是最新版本");
    expect(screen.queryByRole("button", { name: /立即更新/ })).not.toBeInTheDocument();
  });
});
