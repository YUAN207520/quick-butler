import { useCallback, useRef, useState } from "react";

export interface DragPayload {
  groupId: string;
  buttonId: string;
  index: number;
}

export interface DropTarget {
  groupId: string;
  /** 插入位置索引；等于该分组按钮数量时表示追加到末尾 */
  index: number;
}

/**
 * 原生 HTML5 拖拽实现：跨分组移动 + 组内排序。
 * 使用 ref 保存 payload，避免 dragstart 中 setState 造成的数据竞争。
 */
export function useButtonDrag(
  onMove: (from: DragPayload, to: DropTarget) => void,
) {
  const payloadRef = useRef<DragPayload | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  /** 缓存每个按钮的中心点，避免 dragover 每帧触发同步布局 */
  const rectCacheRef = useRef<Map<string, number>>(new Map());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  /** 仅在落点真正变化时才触发渲染，避免 dragover 每秒 60 次的无谓重渲染 */
  const updateDropTarget = useCallback((next: DropTarget | null) => {
    const prev = dropTargetRef.current;
    if (
      prev === next ||
      (prev &&
        next &&
        prev.groupId === next.groupId &&
        prev.index === next.index)
    ) {
      return;
    }
    dropTargetRef.current = next;
    setDropTarget(next);
  }, []);

  const startDrag = useCallback(
    (e: React.DragEvent, payload: DragPayload) => {
      payloadRef.current = payload;
      rectCacheRef.current.clear();
      setDraggingId(payload.buttonId);
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", payload.buttonId);
    },
    [],
  );

  const dragOverButton = useCallback(
    (e: React.DragEvent, groupId: string, index: number) => {
      if (!payloadRef.current) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const el = e.currentTarget as HTMLElement;
      const key = `${groupId}:${index}`;
      let mid = rectCacheRef.current.get(key);
      if (mid === undefined) {
        const rect = el.getBoundingClientRect();
        mid = rect.top + rect.height / 2;
        rectCacheRef.current.set(key, mid);
      }
      updateDropTarget({ groupId, index: e.clientY > mid ? index + 1 : index });
    },
    [updateDropTarget],
  );

  const dropOnPanel = useCallback(
    (e: React.DragEvent, groupId: string, count: number) => {
      if (!payloadRef.current) return;
      e.preventDefault();
      const from = payloadRef.current;
      const target = dropTargetRef.current ?? { groupId, index: count };
      // 同组内向后移动时，移除元素会让目标索引前移一位
      const adjusted =
        from.groupId === target.groupId && from.index < target.index
          ? { ...target, index: target.index - 1 }
          : target;
      onMove(from, adjusted);
      payloadRef.current = null;
      dropTargetRef.current = null;
      setDraggingId(null);
      setDropTarget(null);
    },
    [onMove],
  );

  const endDrag = useCallback(() => {
    payloadRef.current = null;
    dropTargetRef.current = null;
    setDraggingId(null);
    setDropTarget(null);
  }, []);

  return { startDrag, dragOverButton, dropOnPanel, endDrag, draggingId, dropTarget };
}