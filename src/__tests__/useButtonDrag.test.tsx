// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useButtonDrag, type DragPayload } from "../hooks/useButtonDrag";

/**
 * 拖拽快照是模块级共享的（跨分组拖拽必需）。拖拽源组件在拖拽过程中
 * 卸载时不会收到 dragend，快照会残留非空 payload，此后悬停任意格子
 * 都会被当成有效拖拽。hook 的卸载清理必须兜住这种情况。
 */

afterEach(cleanup);

const payload: DragPayload = { groupId: "g1", buttonId: "b1", index: 0 };

/** 暴露 hook 返回值供直接调用；在 effect 里赋值，避免渲染期写外部变量 */
let api: ReturnType<typeof useButtonDrag>;

function Host({ onMove }: { onMove: () => void }) {
  const drag = useButtonDrag(onMove, "g1");
  useEffect(() => {
    api = drag;
  });
  return <div />;
}

/** 模拟一次 dragEvent：只用到 preventDefault 与 dataTransfer */
function dragEvent() {
  return {
    preventDefault: vi.fn(),
    dataTransfer: { effectAllowed: "", dropEffect: "", setData: vi.fn() },
  } as unknown as React.DragEvent;
}

describe("useButtonDrag 卸载清理", () => {
  it("拖拽中卸载后，快照不再残留拖拽源", async () => {
    const onMove = vi.fn();
    const view = render(<Host onMove={onMove} />);

    act(() => api.startDrag(dragEvent(), payload));
    expect(api.draggingId).toBe("b1");

    // 拖拽进行中组件被卸载（列表重渲染、分组被移除等）
    view.unmount();

    // 重新挂载后快照必须是干净的，否则悬停会 preventDefault 并高亮
    render(<Host onMove={onMove} />);
    expect(api.draggingId).toBeNull();
    expect(api.dropTarget).toBeNull();

    // 残留的 payload 会让这次 dragOver 被当成有效落点
    act(() => api.dragOverButton(dragEvent(), "g1", 0));
    expect(api.dropTarget).toBeNull();
  });
});
