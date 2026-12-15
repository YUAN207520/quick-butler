import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** mock 掉 Tauri invoke，按调用顺序记录请求并返回成功 */
const calls: { cmd: string; req: unknown }[] = [];
let invokeDelayMs = 0;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, payload?: { req: unknown }) => {
    calls.push({ cmd, req: payload?.req });
    if (invokeDelayMs > 0) await new Promise((r) => setTimeout(r, invokeDelayMs));
    return { ok: true, message: `${cmd} ok` };
  }),
}));

const { launchMultiTargets } = await import("../lib/ipc");

const req = (n: number) => ({ kind: "url" as const, target: `https://example.com/${n}` });

describe("launchMultiTargets", () => {
  beforeEach(() => {
    calls.length = 0;
    invokeDelayMs = 0;
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("空列表直接返回空数组，不调用后端", async () => {
    const out = await launchMultiTargets([], 0);
    expect(out).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("gap 为 0 时并发启动，结果顺序与传入一致", async () => {
    invokeDelayMs = 20;
    const out = await launchMultiTargets([req(0), req(1), req(2)], 0);
    expect(out).toHaveLength(3);
    expect(out.every((r) => r.ok)).toBe(true);
    expect(calls.map((c) => (c.req as { target: string }).target)).toEqual([
      "https://example.com/0",
      "https://example.com/1",
      "https://example.com/2",
    ]);
  });

  it("gap > 0 时按传入顺序串行启动", async () => {
    const out = await launchMultiTargets([req(0), req(1)], 10);
    expect(out).toHaveLength(2);
    // 串行保证：调用顺序严格等于传入顺序
    expect(calls.map((c) => (c.req as { target: string }).target)).toEqual([
      "https://example.com/0",
      "https://example.com/1",
    ]);
  });

  it("串行模式下前一个失败不影响后续启动", async () => {
    // 第二个请求打回失败，验证循环不提前中断
    const mod = await import("@tauri-apps/api/core");
    let n = 0;
    vi.mocked(mod.invoke).mockImplementation((async (cmd: string, args?: unknown) => {
      const payload = args as { req: unknown } | undefined;
      calls.push({ cmd, req: payload?.req });
      n += 1;
      return n === 2 ? { ok: false, message: "第二个失败" } : { ok: true, message: "ok" };
    }) as typeof mod.invoke);
    const out = await launchMultiTargets([req(0), req(1), req(2)], 5);
    expect(out.map((r) => r.ok)).toEqual([true, false, true]);
    expect(calls).toHaveLength(3);
  });
});
