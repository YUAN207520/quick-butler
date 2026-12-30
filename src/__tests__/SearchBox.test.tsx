// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { SearchBox } from "../components/SearchBox";
import { useSearchStore } from "../store/configStore";

afterEach(() => {
  cleanup();
  act(() => useSearchStore.setState({ query: "" }));
});

describe("SearchBox", () => {
  it("输入框可通过无障碍名称定位", () => {
    render(<SearchBox />);
    expect(screen.getByRole("textbox", { name: "搜索按钮名称、目标路径" })).toBeInTheDocument();
  });

  it("有内容时才出现清除按钮，且带无障碍名称", async () => {
    const user = userEvent.setup();
    render(<SearchBox />);
    expect(screen.queryByRole("button", { name: "清除搜索内容" })).not.toBeInTheDocument();

    await user.type(screen.getByRole("textbox"), "abc");
    await user.click(screen.getByRole("button", { name: "清除搜索内容" }));

    expect(useSearchStore.getState().query).toBe("");
    expect(screen.queryByRole("button", { name: "清除搜索内容" })).not.toBeInTheDocument();
  });

  it("Escape 清空搜索词", async () => {
    const user = userEvent.setup();
    render(<SearchBox />);
    const input = screen.getByRole("textbox");
    await user.type(input, "abc");
    await user.keyboard("{Escape}");
    expect(useSearchStore.getState().query).toBe("");
  });
});
