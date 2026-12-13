import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../lib/normalize";
import { MIGRATION_CLEAR_DEFAULTS, migrateClearDefaults } from "../lib/migrations";
import { createDefaultConfig } from "../lib/defaults";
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

describe("migrateClearDefaults", () => {
  it("已执行过迁移则原样返回同一对象", () => {
    const config: AppConfig = {
      ...configOf([group("g1", [button("a")])]),
      migrations: [MIGRATION_CLEAR_DEFAULTS],
    };
    const out = migrateClearDefaults(config);
    expect(out.changed).toBe(false);
    expect(out.config).toBe(config);
  });

  it("清空所有分组的按钮但保留分组结构与列数", () => {
    const config = configOf([
      group("g1", [button("a"), button("b")], 2),
      group("g2", [button("c")], 3),
    ]);
    const out = migrateClearDefaults(config);
    expect(out.changed).toBe(true);
    expect(out.config.groups).toHaveLength(2);
    expect(out.config.groups[0]!.buttons).toEqual([]);
    expect(out.config.groups[1]!.buttons).toEqual([]);
    // 分组 id、标题、列数必须原样保留，否则用户要重新调结构
    expect(out.config.groups[0]!.id).toBe("g1");
    expect(out.config.groups[0]!.columns).toBe(2);
    expect(out.config.groups[1]!.columns).toBe(3);
  });

  it("用户自己添加的按钮也会被清空（已确认的破坏性行为）", () => {
    const config = configOf([group("g1", [button("mine", "我的自制按钮")])]);
    const out = migrateClearDefaults(config);
    expect(out.config.groups[0]!.buttons).toHaveLength(0);
  });

  it("已经是空分组时保持引用不变但仍记录迁移 id", () => {
    const empty = group("g1", []);
    const out = migrateClearDefaults(configOf([empty]));
    expect(out.changed).toBe(false);
    // 无按钮可清时分组引用不变，避免无意义的重建
    expect(out.config.groups[0]).toBe(empty);
    expect(out.config.migrations).toContain(MIGRATION_CLEAR_DEFAULTS);
  });

  it("默认配置本身已是空按钮，重复执行迁移不再改动", () => {
    const defaults = createDefaultConfig();
    expect(defaults.groups.every((g) => g.buttons.length === 0)).toBe(true);
    // 默认配置已写入迁移 id，直接跳过
    const out = migrateClearDefaults(defaults);
    expect(out.changed).toBe(false);
    expect(out.config).toBe(defaults);
  });

  it("无任何分组可清空时也记录迁移标记", () => {
    const out = migrateClearDefaults(configOf([group("unknown", [])]));
    expect(out.config.migrations).toContain(MIGRATION_CLEAR_DEFAULTS);
  });
});
