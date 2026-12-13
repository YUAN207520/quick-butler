import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkForUpdate, isNewer } from "../lib/update";

/**
 * 版本比较测试。只覆盖纯逻辑，网络与 fetch 在组件层，不在此处。
 * 关键点：不依赖字符串字典序（"1.10.0" 必须大于 "1.9.0"）。
 */
describe("isNewer", () => {
  it("主版本更高时判定为新版本", () => {
    expect(isNewer("2.0.0", "1.9.9")).toBe(true);
  });

  it("次版本更高时判定为新版本（不受字符串序影响）", () => {
    expect(isNewer("1.10.0", "1.9.0")).toBe(true);
    expect(isNewer("1.2.0", "1.10.0")).toBe(false);
  });

  it("修订号更高时判定为新版本", () => {
    expect(isNewer("1.0.10", "1.0.9")).toBe(true);
  });

  it("版本相同判定为不是新版本", () => {
    expect(isNewer("1.0.0", "1.0.0")).toBe(false);
  });

  it("忽略 v 前缀与首尾空白", () => {
    expect(isNewer("v1.1.0", "1.0.0")).toBe(true);
    expect(isNewer("  1.0.1 ", "1.0.0")).toBe(true);
  });

  it("段数不一致时缺失段按 0 处理", () => {
    expect(isNewer("1.1", "1.0.9")).toBe(true);
    expect(isNewer("1.0", "1.0.0")).toBe(false);
    expect(isNewer("1.0.0.1", "1.0.0")).toBe(true);
  });

  it("本地版本更高时不提示更新", () => {
    expect(isNewer("1.0.0", "1.1.0")).toBe(false);
  });
});

describe("checkForUpdate", () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** 构造 fetch 的假响应 */
  const fakeFetch = (body: unknown, ok = true) =>
    vi.fn().mockResolvedValue({
      ok,
      json: async () => body,
    }) as unknown as typeof fetch;

  it("列表接口返回新版本时给出 available=true", async () => {
    globalThis.fetch = fakeFetch([
      { tag_name: "v9.9.9", html_url: "https://example.com/r", draft: false, prerelease: false },
    ]);
    const info = await checkForUpdate();
    expect(info).not.toBeNull();
    expect(info!.available).toBe(true);
    expect(info!.latest).toBe("9.9.9");
    expect(info!.url).toBe("https://example.com/r");
  });

  it("最新版本等于当前版本时不提示更新", async () => {
    globalThis.fetch = fakeFetch([{ tag_name: "v1.0.0", draft: false, prerelease: false }]);
    const info = await checkForUpdate();
    expect(info!.available).toBe(false);
    expect(info!.latest).toBe("1.0.0");
  });

  it("跳过 draft 与 prerelease，取第一个正式版本", async () => {
    globalThis.fetch = fakeFetch([
      { tag_name: "v9.0.0", draft: true, prerelease: false },
      { tag_name: "v8.5.0", draft: false, prerelease: true },
      { tag_name: "v8.0.0", draft: false, prerelease: false },
    ]);
    const info = await checkForUpdate();
    expect(info!.latest).toBe("8.0.0");
  });

  it("HTTP 非 2xx 时返回 null（静默失败）", async () => {
    globalThis.fetch = fakeFetch({}, false);
    expect(await checkForUpdate()).toBeNull();
  });

  it("网络异常时返回 null，不抛错", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("断网")) as unknown as typeof fetch;
    expect(await checkForUpdate()).toBeNull();
  });

  it("无任何正式版本时返回 null", async () => {
    globalThis.fetch = fakeFetch([{ tag_name: "v1.0.0", draft: true, prerelease: false }]);
    expect(await checkForUpdate()).toBeNull();
  });

  it("响应不是数组时返回 null，不崩溃", async () => {
    globalThis.fetch = fakeFetch({ message: "Not Found" });
    expect(await checkForUpdate()).toBeNull();
  });
});
