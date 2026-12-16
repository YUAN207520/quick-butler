// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Banner 的署名输入在中文输入法组合期间不应写 store：
 * 拼音中间态逐键落盘，进程若在中途被杀，持久化的就是半截拼音。
 * 组合结束后必须补交一次，否则输入的内容会丢。
 */

let renameSpy: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  // Banner 依赖 store；直接 mock 掉，避免拖入持久化链路。
  // 必须提供 getState：Banner 用它比较「内容是否真的变了」。
  renameSpy = vi.fn();
  vi.doMock("../store/configStore", () => {
    const state = {
      config: { designer: "原名" },
      renameDesigner: renameSpy,
    };
    const store = ((sel?: (s: typeof state) => unknown) =>
      sel ? sel(state) : state) as unknown as {
      getState: () => typeof state;
    };
    store.getState = () => state;
    return { useConfigStore: store };
  });
});

afterEach(() => {
  cleanup();
  vi.doUnmock("../store/configStore");
  vi.resetModules();
});

const renderBanner = async () => {
  const { Banner } = await import("../components/Banner");
  render(<Banner />);
  return screen.getByTitle("点击可修改设计人署名") as HTMLInputElement;
};

/**
 * 派发带 isComposing 标记的 input 事件。
 * fireEvent.change 的选项不会挂到事件对象上，必须用 createEvent 手工构造。
 */
const typeWithIme = (input: HTMLInputElement, value: string) => {
  const ev = createEvent.input(input, { target: { value } });
  Object.defineProperty(ev, "isComposing", { value: true });
  fireEvent(input, ev);
};

describe("Banner 署名的输入法处理", () => {
  it("组合期间不写 store", async () => {
    const input = await renderBanner();
    input.focus();

    typeWithIme(input, "zh");

    expect(renameSpy).not.toHaveBeenCalled();
    // 草稿要跟着更新，否则输入框显示不出正在输入的内容
    expect(input.value).toBe("zh");
  });

  it("组合结束后补交一次，内容不丢", async () => {
    const input = await renderBanner();
    input.focus();

    typeWithIme(input, "张三");
    expect(renameSpy).not.toHaveBeenCalled();

    // 组合结束：此时才真正落库
    fireEvent.compositionEnd(input);

    expect(renameSpy).toHaveBeenCalledTimes(1);
    expect(renameSpy).toHaveBeenCalledWith("张三");
  });

  it("非组合的普通输入立即写 store", async () => {
    const user = userEvent.setup();
    const input = await renderBanner();

    await user.click(input);
    await user.clear(input);
    await user.type(input, "李四");

    expect(renameSpy).toHaveBeenCalledWith("李四");
  });
});
