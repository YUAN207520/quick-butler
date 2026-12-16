import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @vitest-environment jsdom
// 时间戳持久化用例依赖 localStorage；jsdom 提供该 API，
// 网络相关用例自己 mock fetch，不影响。
import {
  BACKGROUND_CHECK_INTERVAL_MS,
  checkForUpdate,
  clearReleaseCache,
  CURRENT_VERSION,
  FAILED_CHECK_RETRY_MS,
  firstCheckDelayMs,
  isNewer,
  msUntilNextCheck,
  probeForUpdate,
  readLastCheck,
  writeLastCheck,
} from "../lib/update";

// 自定义通道会 invoke Rust 命令；node 环境下没有 Tauri 运行时，
// 统一在用例内按需 mock，避免每个用例真实调用抛错
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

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

  it("预发布标签不提示更新", () => {
    // 1.0.4-rc1 若被解析成 [1,0,4] 会误当成正式更新推给用户
    expect(isNewer("1.0.4-rc1", "1.0.3")).toBe(false);
    expect(isNewer("1.0.4-beta.2", "1.0.3")).toBe(false);
    expect(isNewer("2.0.0-alpha", "1.9.9")).toBe(false);
  });

  it("构建元数据不影响比较", () => {
    expect(isNewer("1.0.4+build.7", "1.0.3")).toBe(true);
  });
});

describe("checkForUpdate", () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    // releases 列表有 60 秒共享缓存；用例各自 mock 不同的 fetch 响应，
    // 不清缓存会读到上一个用例的结果
    clearReleaseCache();
    // node 环境没有 Tauri 运行时，原生检查必然失败并打日志；
    // 这些用例只关心回退路径，日志噪音不利于定位真正的失败
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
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

  /**
   * 三条通道必须并行发起：自定义通道与插件通道在差网络下都可能耗掉整个
   * 超时窗口，若等它们失败后再去查 API，用户要等好几倍时间。
   * 自定义通道也会先拉一次 releases 列表，因此这里断言的是「一次请求内
   * 并行完成」，而不是总请求数。
   */
  it("原生通道失败时，回退查询已并行完成，不额外等待", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => [{ tag_name: "v9.9.9" }],
    })) as unknown as typeof fetch;

    const started = Date.now();
    const info = await checkForUpdate(50);
    const elapsed = Date.now() - started;

    expect(info?.installable).toBe(false);
    expect(info?.latest).toBe("9.9.9");
    // 插件检查 50ms 超时 + API 立即返回；串行会翻倍
    expect(elapsed).toBeLessThan(200);
  });

  /**
   * 新通道命中时应直接把句柄交给调用方（installable=true）。
   * 这条路径绕开了 github.com，是有新版本时首选的形式。
   */
  it("自定义原生通道命中时直接返回可安装结果", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue({
      rid: 42,
      currentVersion: "1.0.0",
      version: "9.9.9",
      rawJson: {},
    });
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => [
        {
          tag_name: "v9.9.9",
          draft: false,
          prerelease: false,
          assets: [
            { name: "latest.json", id: 1 },
            { name: "quick-butler_9.9.9_x64-setup.exe", id: 2 },
          ],
        },
      ],
    })) as unknown as typeof fetch;

    const info = await checkForUpdate(50);
    expect(info?.available).toBe(true);
    expect(info?.installable).toBe(true);
    expect(info?.latest).toBe("9.9.9");
    expect(invoke).toHaveBeenCalledWith(
      "check_update_native",
      expect.objectContaining({ manifestAssetId: 1, installerAssetId: 2 }),
    );
  });

  /**
   * 「已是最新」是最常走的路径。自定义通道已经确认过，就不能再等插件
   * 通道——那一路在部分网络下要等约 21 秒的 SYN 重传，会让最常见的情况
   * 变成最慢的情况。这里用 5 秒的插件超时验证提前返回。
   */
  it("自定义通道确认已是最新时不等插件通道", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => [{ tag_name: `v${CURRENT_VERSION}`, draft: false, prerelease: false }],
    })) as unknown as typeof fetch;

    const started = Date.now();
    const info = await checkForUpdate(5000);
    const elapsed = Date.now() - started;

    expect(info?.available).toBe(false);
    expect(info?.installable).toBe(true);
    // 插件通道要等满 5 秒超时；提前返回说明没有串行等待
    expect(elapsed).toBeLessThan(2000);
  });

  /** 列表里缺资产（如手工会话未上传 latest.json）时应跳过新通道，不崩 */
  it("自定义通道缺少资产时回退，不抛错", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockClear();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => [{ tag_name: "v9.9.9", draft: false, prerelease: false, assets: [] }],
    })) as unknown as typeof fetch;

    const info = await checkForUpdate(50);
    expect(invoke).not.toHaveBeenCalled();
    expect(info?.installable).toBe(false);
    expect(info?.latest).toBe("9.9.9");
  });
});

/**
 * 后台探测只回答「有没有新版本」，不碰安装句柄。
 * 关键点：它必须与「关于」对话框的检查互不干扰，因此这里断言它
 * 不调用任何 Tauri 命令、结果只是版本号。
 */
describe("probeForUpdate", () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    clearReleaseCache();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const fakeFetch = (body: unknown, ok = true) =>
    vi.fn().mockResolvedValue({
      ok,
      json: async () => body,
    }) as unknown as typeof fetch;

  it("有新版本时返回版本号（不带 v 前缀）", async () => {
    globalThis.fetch = fakeFetch([{ tag_name: "v9.9.9", draft: false, prerelease: false }]);
    expect(await probeForUpdate()).toEqual({ reached: true, latest: "9.9.9" });
  });

  it("已是最新时 reached=true 但 latest 为 null", async () => {
    globalThis.fetch = fakeFetch([{ tag_name: "v1.0.0", draft: false, prerelease: false }]);
    expect(await probeForUpdate()).toEqual({ reached: true, latest: null });
  });

  it("跳过 draft 与 prerelease", async () => {
    globalThis.fetch = fakeFetch([
      { tag_name: "v9.0.0", draft: true, prerelease: false },
      { tag_name: "v8.0.0", draft: false, prerelease: false },
    ]);
    expect(await probeForUpdate()).toEqual({ reached: true, latest: "8.0.0" });
  });

  it("网络异常时 reached=false，不抛错", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("断网")) as unknown as typeof fetch;
    expect(await probeForUpdate()).toEqual({ reached: false, latest: null });
  });

  it("被限流（HTTP 403）时 reached=false", async () => {
    globalThis.fetch = fakeFetch({ message: "API rate limit exceeded" }, false);
    expect(await probeForUpdate()).toEqual({ reached: false, latest: null });
  });

  it("不调用任何 Tauri 命令，不建立安装句柄", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockClear();
    globalThis.fetch = fakeFetch([{ tag_name: "v9.9.9", draft: false, prerelease: false }]);
    await probeForUpdate();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("后台检查调度", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("首次检查延迟固定在 3 秒到 10 分 3 秒之间", () => {
    expect(firstCheckDelayMs(() => 0)).toBe(3000);
    expect(firstCheckDelayMs(() => 0.999999)).toBe(3000 + 600_000 - 1);
  });

  it("抖动足以错开同一出口 IP 下的机器：连续取值互不相同", () => {
    const samples = new Set(Array.from({ length: 20 }, () => firstCheckDelayMs()));
    expect(samples.size).toBeGreaterThan(15);
  });

  it("从未检查过时立刻可查", () => {
    expect(msUntilNextCheck(null)).toBe(0);
  });

  it("成功的检查要等满 24 小时", () => {
    const now = 1_800_000_000_000;
    const record = { at: now, ok: true };
    expect(msUntilNextCheck(record, now)).toBe(BACKGROUND_CHECK_INTERVAL_MS);
    expect(msUntilNextCheck(record, now + BACKGROUND_CHECK_INTERVAL_MS)).toBeLessThanOrEqual(0);
  });

  it("失败的检查只等 30 分钟，限流恢复后能尽快补查", () => {
    const now = 1_800_000_000_000;
    const record = { at: now, ok: false };
    expect(msUntilNextCheck(record, now)).toBe(FAILED_CHECK_RETRY_MS);
    expect(msUntilNextCheck(record, now + FAILED_CHECK_RETRY_MS)).toBeLessThanOrEqual(0);
  });
});

describe("检查记录持久化", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("写入后能读回同一份记录", () => {
    writeLastCheck({ at: 1700000000000, ok: true });
    expect(readLastCheck()).toEqual({ at: 1700000000000, ok: true });
  });

  it("能区分失败记录", () => {
    writeLastCheck({ at: 1700000000000, ok: false });
    expect(readLastCheck()).toEqual({ at: 1700000000000, ok: false });
  });

  it("从未检查过时返回 null", () => {
    expect(readLastCheck()).toBeNull();
  });

  it("旧版本写入的纯时间戳当作成功记录", () => {
    localStorage.setItem("quick-butler.update.lastCheck", "1700000000000");
    expect(readLastCheck()).toEqual({ at: 1700000000000, ok: true });
  });

  it("值损坏时返回 null，不抛错", () => {
    localStorage.setItem("quick-butler.update.lastCheck", "not-a-number");
    expect(readLastCheck()).toBeNull();
  });

  it("字段类型不对时返回 null", () => {
    localStorage.setItem("quick-butler.update.lastCheck", JSON.stringify({ at: "x", ok: true }));
    expect(readLastCheck()).toBeNull();
  });
});
