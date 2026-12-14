import { describe, expect, it } from "vitest";
import {
  clampArgsForLaunch,
  formatArgs,
  parseArgs,
  validateLaunchArgs,
  validateTarget,
} from "../lib/args";
import { MAX_ARGS, MAX_ARG_LEN, MAX_TARGET_LEN, MAX_WORK_DIR_LEN } from "../types/config";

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

  it("引号内的双写引号表示一个字面引号", () => {
    // 与 formatArgs 的转义规则互为逆操作；这样参数里含引号时也能无损往返
    expect(parseArgs('"ab""cd"')).toEqual(['ab"cd']);
    expect(parseArgs('"a""b c"')).toEqual(['a"b c']);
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

  it("参数内含双引号时同样往返无损", () => {
    const args = ["--msg", 'say "hi"', 'a"b'];
    expect(parseArgs(formatArgs(args))).toEqual(args);
  });

  it("含引号的参数会被引号包裹并双写转义", () => {
    expect(formatArgs(['a"b'])).toBe('"a""b"');
  });
});

describe("validateLaunchArgs", () => {
  it("正常参数通过校验", () => {
    expect(validateLaunchArgs(["--profile", "dev"])).toBeNull();
    expect(validateLaunchArgs([], undefined)).toBeNull();
  });

  it("参数数量超过上限时报错", () => {
    const many = Array.from({ length: MAX_ARGS + 1 }, () => "x");
    expect(validateLaunchArgs(many)).toContain("启动参数过多");
  });

  it("恰好达到参数数量上限时通过", () => {
    const atLimit = Array.from({ length: MAX_ARGS }, () => "x");
    expect(validateLaunchArgs(atLimit)).toBeNull();
  });

  it("单个参数按 UTF-8 字节数校验，中文按 3 字节计", () => {
    // 中文字符 3 字节：1366 个汉字 = 4098 字节，超过 4096
    expect(validateLaunchArgs(["中".repeat(1366)])).toContain("过长");
    expect(validateLaunchArgs(["中".repeat(1365)])).toBeNull();
  });

  it("工作目录超限时报错", () => {
    expect(validateLaunchArgs([], "d".repeat(MAX_WORK_DIR_LEN + 1))).toContain("工作目录");
  });
});

describe("validateTarget", () => {
  it("正常路径通过校验", () => {
    expect(validateTarget("C:\\Program Files\\App\\app.exe")).toBeNull();
  });

  it("超过字节上限时报错", () => {
    expect(validateTarget("a".repeat(MAX_TARGET_LEN + 1))).toContain("目标过长");
  });

  it("按 UTF-8 字节计数，中文按 3 字节", () => {
    // 683 个汉字 = 2049 字节，超过 2048
    expect(validateTarget("中".repeat(683))).toContain("目标过长");
    expect(validateTarget("中".repeat(682))).toBeNull();
  });
});

describe("clampArgsForLaunch", () => {
  it("未超限时返回原数组引用", () => {
    const args = ["--a", "b"];
    expect(clampArgsForLaunch(args)).toBe(args);
  });

  it("超量参数被截断到上限", () => {
    const many = Array.from({ length: MAX_ARGS + 5 }, () => "x");
    expect(clampArgsForLaunch(many)).toHaveLength(MAX_ARGS);
  });

  it("截断单个超长参数时不切断多字节字符", () => {
    const out = clampArgsForLaunch(["中".repeat(2000)]);
    expect(out).toHaveLength(1);
    // 结果字节数不超上限，且无替换字符
    expect(new TextEncoder().encode(out[0]!).length).toBeLessThanOrEqual(MAX_ARG_LEN);
    expect(out[0]).not.toContain("\uFFFD");
  });
});
