import { describe, expect, it } from "vitest";
import { formatArgs, parseArgs } from "../lib/args";

describe("parseArgs", () => {
  it("空字符串解析为空数组", () => {
    expect(parseArgs("")).toEqual([]);
  });

  it("仅空白解析为空数组", () => {
    expect(parseArgs("   \t\n ")).toEqual([]);
  });

  it("按空白拆分多个参数", () => {
    expect(parseArgs("--profile dev -v")).toEqual(["--profile", "dev", "-v"]);
  });

  it("双引号包裹的参数保留内部空格", () => {
    expect(parseArgs('--path "C:\\My Docs" -v')).toEqual(["--path", "C:\\My Docs", "-v"]);
  });

  it("反斜杠保持原样（不做转义处理）", () => {
    expect(parseArgs('"C:\\Program Files\\App"')).toEqual(["C:\\Program Files\\App"]);
  });

  it("空引号产生一个空参数", () => {
    expect(parseArgs('""')).toEqual([""]);
    expect(parseArgs('a "" b')).toEqual(["a", "", "b"]);
  });

  it("未闭合的引号把其后全部内容当作一个参数", () => {
    expect(parseArgs('--name "unterminated value')).toEqual(["--name", "unterminated value"]);
  });

  it("引号内的空白不拆分", () => {
    expect(parseArgs('"a b c"')).toEqual(["a b c"]);
  });

  it("相邻引号合并到同一参数", () => {
    expect(parseArgs('"ab""cd"')).toEqual(["abcd"]);
  });
});

describe("formatArgs", () => {
  it("空数组返回空字符串", () => {
    expect(formatArgs([])).toBe("");
  });

  it("无空白的参数不加引号", () => {
    expect(formatArgs(["--profile", "dev"])).toBe("--profile dev");
  });

  it("含空白的参数加双引号", () => {
    expect(formatArgs(["C:\\My Docs"])).toBe('"C:\\My Docs"');
  });

  it("空字符串参数加引号", () => {
    expect(formatArgs([""])).toBe('""');
  });

  it("与 parseArgs 往返一致", () => {
    const args = ["--path", "C:\\My Docs", "", "-v"];
    expect(parseArgs(formatArgs(args))).toEqual(args);
  });
});
