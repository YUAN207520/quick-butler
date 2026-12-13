import { describe, expect, it } from "vitest";
import { makeId } from "../lib/id";

describe("makeId", () => {
  it("带上调用方给的类型前缀", () => {
    expect(makeId("btn")).toMatch(/^btn_/);
    expect(makeId("group")).toMatch(/^group_/);
  });

  it("同一毫秒内连续生成不重复", () => {
    const ids = Array.from({ length: 200 }, () => makeId("btn"));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("不同前缀生成的 id 不重复", () => {
    expect(makeId("a")).not.toBe(makeId("b"));
  });

  it("只含 URL 安全字符（可直接用作 key 或文件名片段）", () => {
    const id = makeId("item_x");
    expect(id).toMatch(/^[A-Za-z0-9_]+$/);
  });
});
