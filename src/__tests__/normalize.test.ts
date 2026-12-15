import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../lib/normalize";
import {
  DEFAULT_DESIGNER,
  GROUP_ROWS,
  MAX_ARGS,
  MAX_BUTTON_LABEL_LEN,
  MAX_BUTTON_NOTE_LEN,
  MAX_DESIGNER_LEN,
  MAX_GROUP_TITLE_LEN,
  MAX_MULTI_GAP_MS,
  MAX_MULTI_ITEMS,
  MAX_TARGET_LEN,
  MAX_WORK_DIR_LEN,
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

describe("normalizeConfig", () => {
  it("按钮超容量时截断到 columns * GROUP_ROWS", () => {
    const buttons = Array.from({ length: GROUP_ROWS + 5 }, (_, i) => button(`b${i}`));
    const out = normalizeConfig(configOf([group("g1", buttons, 1)]));
    expect(out.groups[0]!.buttons).toHaveLength(GROUP_ROWS);
  });

  it("超容量时优先保留真实按钮而非占位符", () => {
    const real = Array.from({ length: GROUP_ROWS }, (_, i) => button(`r${i}`));
    const pads = [createPlaceholder("p1"), createPlaceholder("p2")];
    const out = normalizeConfig(configOf([group("g1", [...real, ...pads], 1)]));
    expect(out.groups[0]!.buttons).toHaveLength(GROUP_ROWS);
    expect(out.groups[0]!.buttons.every((b) => !isPlaceholder(b))).toBe(true);
  });

  it("超容量截断不打乱保留项的相对顺序", () => {
    // 交错布局：占位 真实 占位 真实 ...，容量 10 时多出 2 个
    const items = Array.from({ length: GROUP_ROWS + 2 }, (_, i) =>
      i % 2 === 0 ? createPlaceholder(`p${i}`) : button(`r${i}`),
    );
    const out = normalizeConfig(configOf([group("g1", items, 1)]));
    const kept = out.groups[0]!.buttons;
    expect(kept).toHaveLength(GROUP_ROWS);
    // 保留项必须是原序列的子序列：顺序不变、无重排
    const original = items.map((b) => b.id);
    let cursor = 0;
    for (const b of kept) {
      const at = original.indexOf(b.id, cursor);
      expect(at).toBeGreaterThanOrEqual(0);
      cursor = at + 1;
    }
  });

  it("超容量时优先从尾部丢弃占位符，真实按钮位置不变", () => {
    // 容量 10（1 列）；前 9 个真实按钮，末尾 3 个占位，超 2 个。
    // 应丢弃末尾 2 个占位，真实按钮与剩下 1 个占位位置完全不变。
    const reals = Array.from({ length: 9 }, (_, i) => button(`r${i}`));
    const pads = [createPlaceholder("p0"), createPlaceholder("p1"), createPlaceholder("p2")];
    const out = normalizeConfig(configOf([group("g1", [...reals, ...pads], 1)]));
    const kept = out.groups[0]!.buttons;
    expect(kept).toHaveLength(GROUP_ROWS);
    expect(kept.map((b) => b.id)).toEqual([...reals.map((b) => b.id), "p0"]);
  });

  it("重复的分组 id 会被重命名", () => {
    const out = normalizeConfig(
      configOf([group("dup", [button("a")]), group("dup", [button("b")])]),
    );
    expect(out.groups[0]!.id).not.toBe(out.groups[1]!.id);
  });

  it("重复的按钮 id 会被重命名，且不影响其他按钮", () => {
    const out = normalizeConfig(
      configOf([group("g1", [button("same"), button("same"), button("other")])]),
    );
    const ids = out.groups[0]!.buttons.map((b) => b.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[2]).toBe("other");
  });

  it("无需收敛时保留按钮内容", () => {
    const out = normalizeConfig(configOf([group("g1", [button("a", "标签")])]));
    expect(out.groups[0]!.buttons[0]!.label).toBe("标签");
  });

  it("容量计算与 groupCapacity 一致", () => {
    const g = group("g1", [], 2);
    expect(groupCapacity(g)).toBe(2 * GROUP_ROWS);
  });

  it("超级按钮成员超上限时截断到 MAX_MULTI_ITEMS", () => {
    // 外部导入的配置可能带数百个成员，点击会并发拉起同量进程，必须收敛
    const items = Array.from({ length: MAX_MULTI_ITEMS + 5 }, (_, i) => ({
      kind: "url" as const,
      target: `https://example.com/${i}`,
      args: [],
    }));
    const multi: ShortcutButton = {
      ...button("m1", "超级"),
      kind: "multi",
      target: "",
      items,
    };
    const out = normalizeConfig(configOf([group("g1", [multi], 2)]));
    expect(out.groups[0]!.buttons[0]!.items).toHaveLength(MAX_MULTI_ITEMS);
    // 保留前 N 个，顺序不变
    expect(out.groups[0]!.buttons[0]!.items[0]!.target).toBe("https://example.com/0");
  });

  it("无需收敛时返回原对象引用", () => {
    // persist 用引用比较判断是否需要落盘：无变更必须返回同一对象
    const input = configOf([group("g1", [button("a", "标签")])]);
    expect(normalizeConfig(input)).toBe(input);
  });

  it("成员数未超上限时保持原对象引用", () => {
    const multi: ShortcutButton = {
      ...button("m1", "超级"),
      kind: "multi",
      // 超级按钮的 accent 会被强制收敛为 rainbow（见下一条用例），
      // 这里先给成合规值，才能验证「无改动时保持引用」
      accent: "rainbow",
      target: "",
      items: [{ kind: "url", target: "https://a.example/", args: [] }],
    };
    const out = normalizeConfig(configOf([group("g1", [multi], 2)]));
    expect(out.groups[0]!.buttons[0]).toBe(multi);
  });

  it("超级按钮的 accent 被强制收敛为 rainbow", () => {
    const multi: ShortcutButton = {
      ...button("m1", "超级"),
      kind: "multi",
      accent: "blue",
      target: "",
      items: [{ kind: "url", target: "https://a.example/", args: [] }],
    };
    const out = normalizeConfig(configOf([group("g1", [multi], 2)]));
    expect(out.groups[0]!.buttons[0]!.accent).toBe("rainbow");
  });

  it("启动参数超量时截断到 MAX_ARGS", () => {
    const many = Array.from({ length: MAX_ARGS + 5 }, () => "x");
    const b: ShortcutButton = { ...button("b1"), kind: "app", target: "C:\\a.exe", args: many };
    const out = normalizeConfig(configOf([group("g1", [b], 2)]));
    expect(out.groups[0]!.buttons[0]!.args).toHaveLength(MAX_ARGS);
  });

  it("超长工作目录被截断且不切断多字节字符", () => {
    const b: ShortcutButton = {
      ...button("b1"),
      kind: "app",
      target: "C:\\a.exe",
      workDir: "中".repeat(500),
    };
    const out = normalizeConfig(configOf([group("g1", [b], 2)]));
    const wd = out.groups[0]!.buttons[0]!.workDir!;
    expect(new TextEncoder().encode(wd).length).toBeLessThanOrEqual(MAX_WORK_DIR_LEN);
    expect(wd).not.toContain("\uFFFD");
  });

  it("超长目标串被截断到 MAX_TARGET_LEN 字节", () => {
    // 导入的配置可能绕过界面 maxLength，必须在此收敛，
    // 否则界面显示正常、点击时后端才报「目标过长」
    const b: ShortcutButton = { ...button("b1"), target: "x".repeat(MAX_TARGET_LEN + 100) };
    const out = normalizeConfig(configOf([group("g1", [b], 2)]));
    const t = out.groups[0]!.buttons[0]!.target;
    expect(new TextEncoder().encode(t).length).toBeLessThanOrEqual(MAX_TARGET_LEN);
  });

  it("超级按钮成员的超长目标串也被收敛", () => {
    const multi: ShortcutButton = {
      ...button("m1", "超级"),
      kind: "multi",
      target: "",
      items: [{ kind: "app", target: "x".repeat(MAX_TARGET_LEN + 1), args: [] }],
    };
    const out = normalizeConfig(configOf([group("g1", [multi], 2)]));
    const it0 = out.groups[0]!.buttons[0]!.items[0]!;
    expect(new TextEncoder().encode(it0.target).length).toBeLessThanOrEqual(MAX_TARGET_LEN);
  });

  it("超级按钮成员的超长参数也被收敛", () => {
    const multi: ShortcutButton = {
      ...button("m1", "超级"),
      kind: "multi",
      target: "",
      items: [
        { kind: "app", target: "C:\\a.exe", args: Array.from({ length: MAX_ARGS + 1 }, () => "y") },
      ],
    };
    const out = normalizeConfig(configOf([group("g1", [multi], 2)]));
    expect(out.groups[0]!.buttons[0]!.items[0]!.args).toHaveLength(MAX_ARGS);
  });

  it("参数未超限时保持原数组引用", () => {
    const args = ["--a", "b"];
    const b: ShortcutButton = { ...button("b1"), kind: "app", target: "C:\\a.exe", args };
    const out = normalizeConfig(configOf([group("g1", [b], 2)]));
    expect(out.groups[0]!.buttons[0]!.args).toBe(args);
  });
});

describe("文本字段收敛（避免整份配置被丢弃）", () => {
  it("空 label 回填默认值而不是报错", () => {
    const b: ShortcutButton = { ...button("b1"), label: "" };
    const out = normalizeConfig(configOf([group("g1", [b], 2)]));
    expect(out.groups[0]!.buttons[0]!.label).toBe("未命名按钮");
  });

  it("超长 label 截断到上限", () => {
    const b: ShortcutButton = { ...button("b1"), label: "x".repeat(200) };
    const out = normalizeConfig(configOf([group("g1", [b], 2)]));
    expect(out.groups[0]!.buttons[0]!.label).toHaveLength(MAX_BUTTON_LABEL_LEN);
  });

  it("超长 note 截断；空 note 归一为 undefined", () => {
    const longNote: ShortcutButton = { ...button("b1"), note: "n".repeat(500) };
    const out = normalizeConfig(configOf([group("g1", [longNote], 2)]));
    expect(out.groups[0]!.buttons[0]!.note).toHaveLength(MAX_BUTTON_NOTE_LEN);

    const emptyNote: ShortcutButton = { ...button("b2"), note: "" };
    const out2 = normalizeConfig(configOf([group("g1", [emptyNote], 2)]));
    expect(out2.groups[0]!.buttons[0]!.note).toBeUndefined();
  });

  it("空分组标题回填兜底值", () => {
    const out = normalizeConfig(configOf([{ ...group("g1", [], 2), title: "" }]));
    expect(out.groups[0]!.title).toBe("未命名分组");
  });

  it("超长分组标题截断到上限", () => {
    const out = normalizeConfig(configOf([{ ...group("g1", [], 2), title: "t".repeat(80) }]));
    expect(out.groups[0]!.title).toHaveLength(MAX_GROUP_TITLE_LEN);
  });

  it("列数夹到 1~4", () => {
    const out = normalizeConfig(
      configOf([
        { ...group("g1", [], 2), columns: 0 },
        { ...group("g2", [], 2), columns: 99 },
      ]),
    );
    expect(out.groups[0]!.columns).toBe(1);
    expect(out.groups[1]!.columns).toBe(4);
  });

  it("空 designer 回填默认署名，超长截断", () => {
    const empty = normalizeConfig({ ...configOf([]), groups: [group("g1", [])], designer: "" });
    expect(empty.designer).toBe(DEFAULT_DESIGNER);
    const long = normalizeConfig({
      ...configOf([]),
      groups: [group("g1", [])],
      designer: "d".repeat(100),
    });
    expect(long.designer).toHaveLength(MAX_DESIGNER_LEN);
  });

  it("文本字段均已合法时保持原对象引用", () => {
    const input = configOf([{ ...group("g1", [button("a", "标签")], 2), title: "分组" }]);
    expect(normalizeConfig(input)).toBe(input);
  });

  it("启动间隔被钳制到 0~MAX_MULTI_GAP_MS 之间", () => {
    const tooBig: ShortcutButton = {
      ...button("m1", "超级"),
      kind: "multi",
      target: "",
      items: [{ kind: "url", target: "https://a.example/", args: [] }],
      launchGapMs: MAX_MULTI_GAP_MS + 100000,
    };
    expect(
      normalizeConfig(configOf([group("g1", [tooBig], 2)])).groups[0]!.buttons[0]!.launchGapMs,
    ).toBe(MAX_MULTI_GAP_MS);

    const negative: ShortcutButton = { ...tooBig, id: "m2", launchGapMs: -500 };
    expect(
      normalizeConfig(configOf([group("g1", [negative], 2)])).groups[0]!.buttons[0]!.launchGapMs,
    ).toBe(0);
  });
});
