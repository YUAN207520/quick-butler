import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfigStore } from "../store/configStore";
import {
  GROUP_ROWS,
  MAX_MULTI_ITEMS,
  createPlaceholder,
  groupCapacity,
  isPlaceholder,
  type AppConfig,
  type ShortcutButton,
  type ShortcutGroup,
} from "../types/config";

const button = (id: string, label = id): ShortcutButton => ({
  id,
  label,
  kind: "url",
  target: "https://example.com/",
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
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

/** 直接注入 config，绕过 scheduleSave，保证用例之间互不影响 */
const reset = (config: AppConfig) => {
  useConfigStore.setState({ config, clipboard: null, loaded: true, saveState: "idle" });
};

const state = () => useConfigStore.getState();
const groupById = (id: string) => state().config.groups.find((g) => g.id === id)!;

beforeEach(() => {
  // scheduleSave 会挂 400ms 的写盘定时器；用假定时器承接，避免测试结束进程挂起
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("addButton", () => {
  it("空分组时追加到末尾", () => {
    reset(configOf([group("g1", [])]));
    const ok = state().addButton("g1", button("tmp", "新按钮"));
    expect(ok).toBe(true);
    expect(groupById("g1").buttons).toHaveLength(1);
    expect(groupById("g1").buttons[0]!.label).toBe("新按钮");
  });

  it("有占位符时替换第一个占位而不是追加", () => {
    reset(configOf([group("g1", [button("a"), createPlaceholder("ph1")])]));
    state().addButton("g1", button("tmp", "新按钮"));
    const buttons = groupById("g1").buttons;
    expect(buttons).toHaveLength(2);
    expect(buttons[1]!.label).toBe("新按钮");
    expect(buttons[0]!.id).toBe("a");
  });

  it("slotId 指向占位符时替换该占位", () => {
    reset(
      configOf([
        group("g1", [createPlaceholder("ph1"), createPlaceholder("ph2"), createPlaceholder("ph3")]),
      ]),
    );
    state().addButton("g1", button("tmp", "指定"), "ph3");
    const buttons = groupById("g1").buttons;
    expect(buttons[2]!.label).toBe("指定");
    expect(isPlaceholder(buttons[0]!)).toBe(true);
    expect(isPlaceholder(buttons[1]!)).toBe(true);
  });

  it("slotId 指向已填按钮时不覆盖，回退到第一个占位", () => {
    reset(
      configOf([group("g1", [button("real"), createPlaceholder("ph1"), createPlaceholder("ph2")])]),
    );
    state().addButton("g1", button("tmp", "新按钮"), "real");
    const buttons = groupById("g1").buttons;
    // 已填按钮保持原样
    expect(buttons[0]!.id).toBe("real");
    // 落到第一个占位上
    expect(buttons[1]!.label).toBe("新按钮");
  });

  it("分组已满且无占位时返回 false", () => {
    const full = Array.from({ length: GROUP_ROWS }, (_, i) => button(`b${i}`));
    reset(configOf([group("g1", full, 1)]));
    expect(state().addButton("g1", button("tmp", "溢出"))).toBe(false);
    expect(groupById("g1").buttons).toHaveLength(GROUP_ROWS);
  });

  it("分组不存在时返回 false", () => {
    reset(configOf([group("g1", [])]));
    expect(state().addButton("nope", button("tmp", "x"))).toBe(false);
  });

  it("新按钮会分配新的唯一 id，不复用传入 id", () => {
    reset(configOf([group("g1", [])]));
    state().addButton("g1", button("hint", "新按钮"), undefined);
    expect(groupById("g1").buttons[0]!.id).not.toBe("hint");
  });
});

describe("updateButton", () => {
  it("按 id 更新指定按钮字段", () => {
    reset(configOf([group("g1", [button("a", "旧名"), button("b", "保留")])]));
    state().updateButton("g1", "a", { label: "新名" });
    const buttons = groupById("g1").buttons;
    expect(buttons[0]!.label).toBe("新名");
    expect(buttons[1]!.label).toBe("保留");
  });

  it("按钮不存在时不产生变更", () => {
    const before = configOf([group("g1", [button("a")])]);
    reset(before);
    state().updateButton("g1", "missing", { label: "x" });
    expect(groupById("g1").buttons[0]!.label).toBe("a");
  });

  it("分组不存在时安全返回", () => {
    reset(configOf([group("g1", [button("a")])]));
    expect(() => state().updateButton("nope", "a", { label: "x" })).not.toThrow();
  });

  it("超级按钮成员超上限时当场截断，不等下次启动 normalize", () => {
    // 本次会话内点击就会并发打开全部成员，因此必须写入前立即截断
    const tooMany = Array.from({ length: MAX_MULTI_ITEMS + 3 }, (_, i) => ({
      kind: "url" as const,
      target: `https://example.com/${i}`,
      args: [],
    }));
    reset(configOf([group("g1", [{ ...button("m1"), kind: "multi", target: "", items: [] }], 2)]));
    state().updateButton("g1", "m1", { items: tooMany });
    const items = groupById("g1").buttons[0]!.items;
    expect(items).toHaveLength(MAX_MULTI_ITEMS);
    expect(items[0]!.target).toBe("https://example.com/0");
  });

  it("成员数在上限内时原样写入", () => {
    const items = [{ kind: "url" as const, target: "https://a.example/", args: [] }];
    reset(configOf([group("g1", [{ ...button("m1"), kind: "multi", target: "", items: [] }], 2)]));
    state().updateButton("g1", "m1", { items });
    expect(groupById("g1").buttons[0]!.items).toHaveLength(1);
  });

  it("成员目标/参数/工作目录超限时当场收敛，不等下次启动 normalize", () => {
    const longTarget = "x".repeat(3000);
    reset(configOf([group("g1", [{ ...button("m1"), kind: "multi", target: "", items: [] }], 2)]));
    state().updateButton("g1", "m1", {
      items: [
        {
          kind: "app",
          target: longTarget,
          args: ["y".repeat(5000)],
          workDir: "z".repeat(2000),
        },
      ],
    });
    const member = groupById("g1").buttons[0]!.items[0]!;
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    expect(bytes(member.target)).toBeLessThanOrEqual(2048);
    expect(bytes(member.args[0]!)).toBeLessThanOrEqual(4096);
    expect(bytes(member.workDir!)).toBeLessThanOrEqual(1024);
  });
});

describe("removeButton", () => {
  it("原位替换为占位，长度不变、后续按钮不前移", () => {
    reset(configOf([group("g1", [button("a"), button("b"), button("c")])]));
    state().removeButton("g1", "b");
    const buttons = groupById("g1").buttons;
    expect(buttons).toHaveLength(3);
    expect(buttons[0]!.id).toBe("a");
    expect(isPlaceholder(buttons[1]!)).toBe(true);
    expect(buttons[2]!.id).toBe("c");
  });

  it("按钮不存在时不变更", () => {
    reset(configOf([group("g1", [button("a")])]));
    state().removeButton("g1", "missing");
    expect(groupById("g1").buttons).toHaveLength(1);
    expect(isPlaceholder(groupById("g1").buttons[0]!)).toBe(false);
  });
});

describe("copyButton / pasteButton", () => {
  it("复制后剪贴板保存按钮内容（不含 id）", () => {
    reset(configOf([group("g1", [button("a", "源按钮")])]));
    expect(state().copyButton("g1", "a")).toBe(true);
    expect(state().clipboard?.label).toBe("源按钮");
    expect(state().clipboard).not.toHaveProperty("id");
  });

  it("复制占位符返回 false 且不写入剪贴板", () => {
    reset(configOf([group("g1", [createPlaceholder("ph")])]));
    expect(state().copyButton("g1", "ph")).toBe(false);
    expect(state().clipboard).toBeNull();
  });

  it("粘贴生成新 id，不会与源按钮冲突", () => {
    reset(configOf([group("g1", [button("a", "源")]), group("g2", [])]));
    state().copyButton("g1", "a");
    state().pasteButton("g2");
    const pasted = groupById("g2").buttons[0]!;
    expect(pasted.label).toBe("源");
    expect(pasted.id).not.toBe("a");
  });

  it("剪贴板为空时粘贴返回 false", () => {
    reset(configOf([group("g1", [])]));
    expect(state().pasteButton("g1")).toBe(false);
  });

  it("粘贴到已满且无占位的分组返回 false", () => {
    const full = Array.from({ length: GROUP_ROWS }, (_, i) => button(`b${i}`));
    reset(configOf([group("g1", [button("src")]), group("g2", full, 1)]));
    state().copyButton("g1", "src");
    expect(state().pasteButton("g2")).toBe(false);
  });

  it("超级按钮的 items 是深拷贝，改剪贴板不影响源按钮", () => {
    const multi: ShortcutButton = {
      ...button("m"),
      kind: "multi",
      target: "",
      accent: "rainbow",
      items: [{ kind: "url", target: "https://a.com/", args: ["--x"] }],
    };
    reset(configOf([group("g1", [multi])]));
    state().copyButton("g1", "m");
    expect(state().clipboard?.items[0]).not.toBe(multi.items[0]);
    expect(state().clipboard?.items[0]!.args).not.toBe(multi.items[0]!.args);
  });
});

describe("moveButton", () => {
  it("跨分组拖到空位：占据该格，源位置留占位，其余按钮不动", () => {
    reset(
      configOf([
        group("g1", [button("a"), button("b")]),
        group("g2", [createPlaceholder("ph1"), button("x")]),
      ]),
    );
    const ok = state().moveButton("g1", "a", "g2", 0);
    expect(ok).toBe(true);
    // 源分组：原位置变成占位，长度与其他按钮位置不变
    const src = groupById("g1").buttons;
    expect(isPlaceholder(src[0]!)).toBe(true);
    expect(src[1]!.id).toBe("b");
    expect(src).toHaveLength(2);
    // 目标分组：占据原占位格，x 位置不变
    const dst = groupById("g2").buttons;
    expect(dst[0]!.id).toBe("a");
    expect(dst[1]!.id).toBe("x");
    expect(dst).toHaveLength(2);
  });

  it("落点已有按钮时两者互换，其他按钮位置一概不变", () => {
    reset(configOf([group("g1", [button("a"), button("b"), button("c"), button("d")])]));
    state().moveButton("g1", "a", "g1", 2);
    expect(groupById("g1").buttons.map((b) => b.id)).toEqual(["c", "b", "a", "d"]);
  });

  it("跨分组落点有按钮时两者互换，互不相关的按钮不受影响", () => {
    reset(
      configOf([
        group("g1", [button("a"), button("b")]),
        group("g2", [button("x"), button("y"), button("z")]),
      ]),
    );
    state().moveButton("g1", "a", "g2", 1);
    expect(groupById("g1").buttons.map((b) => b.id)).toEqual(["y", "b"]);
    expect(groupById("g2").buttons.map((b) => b.id)).toEqual(["x", "a", "z"]);
  });

  it("拖到尾部空白格时落在指定索引，不会补到第一个空位", () => {
    reset(configOf([group("g1", [button("a"), button("b")])]));
    // 分组容量 10，索引 5 是尾部空白格
    state().moveButton("g1", "a", "g1", 5);
    const ids = groupById("g1").buttons.map((b) => b.id);
    // 源格 0 留空，b 位置不变，中间空格补占位，a 落在第 5 格
    expect(isPlaceholder(groupById("g1").buttons[0]!)).toBe(true);
    expect(ids[1]).toBe("b");
    expect(ids[5]).toBe("a");
    expect(groupById("g1").buttons).toHaveLength(6);
  });

  it("拖到自己身上不产生变更但返回 true", () => {
    reset(configOf([group("g1", [button("a"), button("b")])]));
    expect(state().moveButton("g1", "a", "g1", 0)).toBe(true);
    expect(groupById("g1").buttons.map((b) => b.id)).toEqual(["a", "b"]);
  });

  it("目标索引超出容量时钳制到最后一格", () => {
    reset(configOf([group("g1", [button("a"), button("b")]), group("g2", [], 1)]));
    // g2 容量 = 1 列 × GROUP_ROWS
    state().moveButton("g1", "a", "g2", 999);
    const dst = groupById("g2").buttons;
    expect(dst[dst.length - 1]!.id).toBe("a");
    expect(dst).toHaveLength(groupCapacity(groupById("g2")));
  });

  it("目标分组已满且落点为按钮时仍可互换", () => {
    const full = Array.from({ length: GROUP_ROWS }, (_, i) => button(`f${i}`));
    reset(configOf([group("g1", [button("a")]), group("g2", full, 1)]));
    const ok = state().moveButton("g1", "a", "g2", 0);
    expect(ok).toBe(true);
    // 互换：g1 的源格子被 g2 的 f0 占据，g2 的第一格变成 a
    expect(groupById("g2").buttons[0]!.id).toBe("a");
    expect(groupById("g1").buttons[0]!.id).toBe("f0");
  });

  it("按钮不存在时返回 false 且不改动任何分组", () => {
    reset(configOf([group("g1", [button("a")]), group("g2", [])]));
    expect(state().moveButton("g1", "missing", "g2", 0)).toBe(false);
    expect(groupById("g1").buttons[0]!.id).toBe("a");
    expect(groupById("g2").buttons).toHaveLength(0);
  });

  it("占位符不能作为移动源", () => {
    // 占位符在界面上不可拖拽；若被当作源按钮，会把它从原位摘走来「移动」一个空槽
    reset(configOf([group("g1", [createPlaceholder("ph1"), button("a")]), group("g2", [])]));
    expect(state().moveButton("g1", "ph1", "g2", 0)).toBe(false);
    expect(isPlaceholder(groupById("g1").buttons[0]!)).toBe(true);
    expect(groupById("g2").buttons).toHaveLength(0);
  });
});

describe("renameGroup / renameDesigner", () => {
  it("renameGroup 去空格并截断到 24 字符", () => {
    reset(configOf([group("g1", [])]));
    state().renameGroup("g1", "  " + "x".repeat(40) + "  ");
    expect(groupById("g1").title).toBe("x".repeat(24));
  });

  it("renameGroup 标题为空白时不生效", () => {
    reset(configOf([group("g1", [])]));
    state().renameGroup("g1", "   ");
    expect(groupById("g1").title).toBe("g1");
  });

  it("renameDesigner 截断到 60 字符", () => {
    reset(configOf([group("g1", [])]));
    state().renameDesigner("y".repeat(100));
    expect(state().config.designer).toBe("y".repeat(60));
  });
});

describe("容量边界", () => {
  it("groupCapacity 与 columns * GROUP_ROWS 一致", () => {
    const g = group("g1", [], 2);
    expect(groupCapacity(g)).toBe(2 * GROUP_ROWS);
  });

  it("两列分组可容纳 20 个按钮", () => {
    const nineteen = Array.from({ length: 19 }, (_, i) => button(`b${i}`));
    reset(configOf([group("g1", nineteen, 2)]));
    expect(state().addButton("g1", button("tmp", "第20个"))).toBe(true);
    expect(groupById("g1").buttons).toHaveLength(20);
    expect(state().addButton("g1", button("tmp2", "第21个"))).toBe(false);
  });
});

describe("init 失败兜底", () => {
  it("加载抛错时仍放行界面并回落到默认配置", async () => {
    // 模拟 loadConfig 抛出意外错误：必须让 loaded 变 true 并给出默认配置，
    // 否则界面会一直停在「正在加载配置…」，窗口也可能永不显示
    const persist = await import("../lib/persist");
    const spy = vi.spyOn(persist, "loadConfig").mockRejectedValueOnce(new Error("boom"));
    try {
      useConfigStore.setState({ loaded: false, config: configOf([group("g1", [])]) });
      await useConfigStore.getState().init();
      const s = state();
      expect(s.loaded).toBe(true);
      expect(s.config.groups.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });
});
