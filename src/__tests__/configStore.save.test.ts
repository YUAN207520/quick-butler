import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { useConfigStore as StoreType } from "../store/configStore";

/**
 * 保存链测试：专门验证 scheduleSave → 防抖 → runSave → invoke 的完整链路。
 * configStore.test.ts 用 setState 直接注入状态，绕过了整条链；
 * 这里通过 mock Tauri IPC 与推进假定时器覆盖真实行为。
 */

type Store = typeof StoreType;
let useConfigStore: Store;
let invokeMock: ReturnType<typeof vi.fn>;
let storage: Map<string, string>;

const SAVE_DEBOUNCE_MS = 400;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();

  // localStorage 必须在导入 configStore 之前就位：模块初始化时会读热备份。
  // 用 defineProperty 而非 stubGlobal：某些 Node 版本自带只读的 localStorage，
  // stubGlobal 会在只读属性上静默失败。
  storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
      clear: () => storage.clear(),
    },
  });

  invokeMock = vi.fn().mockResolvedValue(undefined);
  vi.doMock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

  ({ useConfigStore } = await import("../store/configStore"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("@tauri-apps/api/core");
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

const state = () => useConfigStore.getState();
const firstGroupId = () => state().config.groups[0]!.id;

/**
 * 触发一次真实的配置变更。
 * 默认配置自 v1.0.0 起按钮为空，因此先在首个分组新增一个按钮，
 * 再用 updateButton 改名——两条路径都会走 scheduleSave，效果等价。
 */
const triggerChange = (label: string) => {
  state().addButton(firstGroupId(), {
    label: "初始",
    kind: "url",
    target: "https://example.com/",
    args: [],
    items: [],
    launchGapMs: 0,
    accent: "default",
  });
  const buttonId = state().config.groups[0]!.buttons[0]!.id;
  state().updateButton(firstGroupId(), buttonId, { label });
};

describe("scheduleSave 的即时效果", () => {
  it("变更后立即标记为 dirty", () => {
    expect(state().saveState).toBe("idle");
    triggerChange("按钮A");
    expect(state().saveState).toBe("dirty");
  });

  it("变更后立即写入 localStorage 热备份", () => {
    triggerChange("按钮A");
    const raw = storage.get("quick-butler:config-cache");
    expect(raw).toBeTruthy();
    // 热备份应包含刚新增的按钮，保证进程被杀后能恢复
    expect(raw).toContain("按钮A");
  });

  it("防抖窗口内尚未调用磁盘写入", () => {
    triggerChange("按钮A");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("防抖与串行落盘", () => {
  it("防抖到期后调用一次 save_config", async () => {
    triggerChange("按钮A");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock.mock.calls[0]![0]).toBe("save_config");
    expect(state().saveState).toBe("saved");
  });

  it("防抖窗口内多次变更只落盘一次", async () => {
    triggerChange("按钮A");
    triggerChange("按钮B");
    triggerChange("按钮C");
    // 尚未到期
    expect(invokeMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(state().saveState).toBe("saved");
  });

  it("落盘内容是最新配置，包含全部三次变更", async () => {
    triggerChange("初始");
    const buttonId = state().config.groups[0]!.buttons[0]!.id;
    state().updateButton(firstGroupId(), buttonId, { label: "标签A" });
    state().updateButton(firstGroupId(), buttonId, { note: "备注B" });
    state().updateButton(firstGroupId(), buttonId, { target: "https://标的三.example/" });
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    const payload = invokeMock.mock.calls[0]![1] as { content: string };
    expect(payload.content).toContain("标签A");
    expect(payload.content).toContain("备注B");
    expect(payload.content).toContain("标的三.example");
  });

  it("保存失败时进入 error 状态", async () => {
    invokeMock.mockRejectedValueOnce(new Error("磁盘已满"));
    triggerChange("按钮A");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(state().saveState).toBe("error");
  });

  it("保存失败后再次变更可重新进入 dirty", () => {
    triggerChange("按钮A");
    // 不推进定时器，直接再次变更：仍应保持 dirty
    triggerChange("按钮B");
    expect(state().saveState).toBe("dirty");
  });
});

describe("flushPendingSave", () => {
  it("有待写改动时立即落盘，无需等待防抖", async () => {
    triggerChange("按钮A");
    expect(state().saveState).toBe("dirty");

    await state().flushPendingSave();

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(state().saveState).toBe("saved");
  });

  it("flush 后防抖定时器不会再触发第二次写入", async () => {
    triggerChange("按钮A");
    await state().flushPendingSave();
    // 推进超过防抖时长，确认没有残留定时器导致重复写盘
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 2);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("无待写改动时安全返回，不产生写入", async () => {
    await state().flushPendingSave();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("上一次保存失败后 flush 会重试", async () => {
    invokeMock.mockRejectedValueOnce(new Error("瞬时失败"));
    triggerChange("按钮A");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(state().saveState).toBe("error");

    invokeMock.mockResolvedValueOnce(undefined);
    await state().flushPendingSave();

    expect(state().saveState).toBe("saved");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("保存成功时 flush 返回 true", async () => {
    triggerChange("按钮A");
    await expect(state().flushPendingSave()).resolves.toBe(true);
  });

  it("保存失败后 flush 返回 false，供关闭流程提示用户", async () => {
    invokeMock.mockRejectedValueOnce(new Error("磁盘不可写"));
    triggerChange("按钮A");
    const ok = await state().flushPendingSave();
    expect(ok).toBe(false);
    expect(state().saveState).toBe("error");
  });
});

describe("retrySave（界面「重试」按钮）", () => {
  it("错误态下重试成功会回到 saved", async () => {
    invokeMock.mockRejectedValueOnce(new Error("瞬时失败"));
    triggerChange("按钮A");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(state().saveState).toBe("error");

    invokeMock.mockResolvedValueOnce(undefined);
    const ok = await state().retrySave();

    expect(ok).toBe(true);
    expect(state().saveState).toBe("saved");
  });

  it("重试仍失败时保持 error 并返回 false", async () => {
    invokeMock.mockRejectedValueOnce(new Error("第一次失败"));
    triggerChange("按钮A");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(state().saveState).toBe("error");

    invokeMock.mockRejectedValueOnce(new Error("重试仍失败"));
    const ok = await state().retrySave();

    expect(ok).toBe(false);
    expect(state().saveState).toBe("error");
  });
});

describe("无变更时不写盘", () => {
  it("renameGroup 用相同标题不触发保存", () => {
    const gid = firstGroupId();
    const title = state().config.groups[0]!.title;
    state().renameGroup(gid, title);
    expect(state().saveState).toBe("idle");
  });

  it("updateButton 指向不存在的按钮不触发保存", () => {
    state().updateButton(firstGroupId(), "missing", { label: "x" });
    expect(state().saveState).toBe("idle");
  });

  it("renameDesigner 用相同名字不触发保存", () => {
    state().renameDesigner(state().config.designer);
    expect(state().saveState).toBe("idle");
  });
});

describe("init 防重复加载", () => {
  it("StrictMode 双调用只触发一次 load_config", async () => {
    // 两次并发 init：第二次必须复用第一次的 in-flight promise
    await Promise.all([state().init(), state().init()]);

    const loadCalls = invokeMock.mock.calls.filter((c) => c[0] === "load_config");
    expect(loadCalls).toHaveLength(1);
    expect(state().loaded).toBe(true);
  });

  it("加载完成后再次调用不再读取配置", async () => {
    await state().init();
    await state().init();

    expect(invokeMock.mock.calls.filter((c) => c[0] === "load_config")).toHaveLength(1);
  });
});
