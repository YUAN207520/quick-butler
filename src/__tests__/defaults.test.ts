import { describe, expect, it } from "vitest";
import { createDefaultConfig } from "../lib/defaults";
import { GROUP_ROWS, groupCapacity, isPlaceholder, realButtonCount } from "../types/config";

describe("默认配置", () => {
  it("包含 4 个分组，列数分别为 1/2/2/2", () => {
    const cfg = createDefaultConfig();
    expect(cfg.groups.map((g) => g.title)).toEqual(["生活区", "项目管理", "测试工具", "自研软件"]);
    expect(cfg.groups.map((g) => g.columns)).toEqual([1, 2, 2, 2]);
  });

  it("除超级按钮外不预置任何示例按钮", () => {
    const cfg = createDefaultConfig();
    const real = cfg.groups.flatMap((g) => g.buttons.filter((b) => !isPlaceholder(b)));
    // 真实按钮全部是超级按钮
    expect(real.every((b) => b.kind === "multi")).toBe(true);
    expect(real).toHaveLength(4);
  });

  it("超级按钮只出现在中间两个分组，各 2 个", () => {
    const cfg = createDefaultConfig();
    const counts = cfg.groups.map(
      (g) => g.buttons.filter((b) => !isPlaceholder(b) && b.kind === "multi").length,
    );
    expect(counts).toEqual([0, 2, 2, 0]);
  });

  it("超级按钮固定停在最后一行", () => {
    const cfg = createDefaultConfig();
    for (const g of cfg.groups) {
      const capacity = groupCapacity(g);
      const lastRowStart = capacity - g.columns;
      const superIdx = g.buttons.map((b, i) => (b.kind === "multi" ? i : -1)).filter((i) => i >= 0);
      for (const i of superIdx) {
        expect(i).toBeGreaterThanOrEqual(lastRowStart);
      }
    }
  });

  it("槽位填满容量，不产生额外空白格", () => {
    const cfg = createDefaultConfig();
    for (const g of cfg.groups) {
      expect(g.buttons).toHaveLength(groupCapacity(g));
    }
  });

  it("真实按钮计数只含超级按钮", () => {
    const cfg = createDefaultConfig();
    expect(cfg.groups.map((g) => realButtonCount(g))).toEqual([0, 2, 2, 0]);
  });

  it("超级按钮成员为单目标类型，且带九彩配色", () => {
    const cfg = createDefaultConfig();
    const supers = cfg.groups.flatMap((g) => g.buttons.filter((b) => b.kind === "multi"));
    expect(supers.map((b) => b.label)).toEqual(["超级办公", "超级开发", "超级调试", "超级资料"]);
    for (const s of supers) {
      expect(s.accent).toBe("rainbow");
      expect(s.items.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("行数常量固定为 10", () => {
    expect(GROUP_ROWS).toBe(10);
  });
});
