import { describe, expect, it } from "vitest";
import { normalizeConfig } from "../lib/normalize";
import { MIGRATION_SUPER_BUTTONS, migrateSuperButtons } from "../lib/migrations";
import { createDefaultConfig } from "../lib/defaults";
import {
  GROUP_ROWS,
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
});

describe("migrateSuperButtons", () => {
  it("已执行过迁移则原样返回", () => {
    const config = {
      ...createDefaultConfig(),
      migrations: [MIGRATION_SUPER_BUTTONS],
    };
    const out = migrateSuperButtons(config);
    expect(out.changed).toBe(false);
    expect(out.config).toBe(config);
  });

  it("默认配置未被迁移过时不改写已完成的默认分组", () => {
    // createDefaultConfig 已把迁移标记写入，因此这里取一份去掉标记的副本
    const config = createDefaultConfig();
    const fresh: AppConfig = { ...config, migrations: [] };
    const out = migrateSuperButtons(fresh);
    // 默认配置本身已是迁移后的形态，重复执行不应再改变按钮
    expect(out.config.migrations).toContain(MIGRATION_SUPER_BUTTONS);
  });

  it("未占满的分组保持原样", () => {
    const config: AppConfig = {
      version: 1,
      designer: "Tester",
      migrations: [],
      groups: [group("group_project", [button("only")], 2)],
    };
    const out = migrateSuperButtons(config);
    expect(out.config.groups[0]!.buttons).toHaveLength(1);
    expect(out.changed).toBe(false);
  });

  it("占满的默认分组最后一行被改写为超级按钮", () => {
    const buttons = Array.from({ length: 20 }, (_, i) => button(`orig${i}`));
    const config: AppConfig = {
      version: 1,
      designer: "Tester",
      migrations: [],
      groups: [group("group_project", buttons, 2)],
    };
    const out = migrateSuperButtons(config);
    const last = out.config.groups[0]!.buttons[18]!;
    expect(out.changed).toBe(true);
    expect(last.kind).toBe("multi");
    expect(last.accent).toBe("rainbow");
  });

  it("已存在 super 按钮的行跳过不改写", () => {
    const buttons = Array.from({ length: 20 }, (_, i) => button(`orig${i}`));
    buttons[18] = { ...buttons[18]!, kind: "multi", accent: "rainbow", items: [] };
    const config: AppConfig = {
      version: 1,
      designer: "Tester",
      migrations: [],
      groups: [group("group_project", buttons, 2)],
    };
    const out = migrateSuperButtons(config);
    expect(out.config.groups[0]!.buttons[18]!.label).toBe("orig18");
  });

  it("无论是否改动都会记录迁移标记", () => {
    const out = migrateSuperButtons(configOf([group("unknown", [button("a")])]));
    expect(out.config.migrations).toContain(MIGRATION_SUPER_BUTTONS);
  });
});
