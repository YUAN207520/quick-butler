import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../lib/normalize";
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
      target: "",
      items: [{ kind: "url", target: "https://a.example/", args: [] }],
    };
    const out = normalizeConfig(configOf([group("g1", [multi], 2)]));
    expect(out.groups[0]!.buttons[0]).toBe(multi);
  });
});
