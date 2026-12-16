import { useCallback, useEffect, useSyncExternalStore } from "react";

export interface DragPayload {
  groupId: string;
  buttonId: string;
  index: number;
}

export interface DropTarget {
  groupId: string;
  /** 目标格子索引；移动语义是「占据空位 / 与已有按钮互换」 */
  index: number;
}

interface DragSnapshot {
  payload: DragPayload | null;
  draggingId: string | null;
  dropTarget: DropTarget | null;
}

/**
 * 拖拽源与落点可能位于不同的 GroupPanel 实例中，
 * 因此拖拽状态必须放在模块级共享，否则跨分组移动整体失效、
 * 且取消拖拽后目标面板的落点线会残留。
 */
let snapshot: DragSnapshot = { payload: null, draggingId: null, dropTarget: null };
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function commit(patch: Partial<DragSnapshot>) {
  const next = { ...snapshot, ...patch };
  const sameDrop =
    next.dropTarget === snapshot.dropTarget ||
    (next.dropTarget !== null &&
      snapshot.dropTarget !== null &&
      next.dropTarget.groupId === snapshot.dropTarget.groupId &&
      next.dropTarget.index === snapshot.dropTarget.index);
  if (next.payload === snapshot.payload && next.draggingId === snapshot.draggingId && sameDrop) {
    return;
  }
  snapshot = next;
  listeners.forEach((l) => l());
}

/**
 * 原生 HTML5 拖拽实现：跨分组移动 + 组内排序。
 * payload 存于模块级快照，避免 dragstart 中 setState 造成的数据竞争。
 *
 * groupId 用于把订阅收窄到「与本分组相关」的部分：拖拽其他分组时，
 * 本面板读到的拖拽源与落点始终为 null，不会跟着重渲染。
 */
export function useButtonDrag(
  onMove: (from: DragPayload, to: DropTarget) => void,
  groupId: string,
) {
  // 只有拖拽源位于本分组时才返回 id；其余分组一律 null，
  // 这样落点跨分组变化不会连带重渲染无关面板
  const readDraggingId = useCallback(
    () => (snapshot.payload?.groupId === groupId ? snapshot.draggingId : null),
    [groupId],
  );
  const readDropTarget = useCallback(
    () => (snapshot.dropTarget?.groupId === groupId ? snapshot.dropTarget : null),
    [groupId],
  );
  const draggingId = useSyncExternalStore(subscribe, readDraggingId);
  const dropTarget = useSyncExternalStore(subscribe, readDropTarget);

  const startDrag = useCallback((e: React.DragEvent, payload: DragPayload) => {
    commit({ payload, draggingId: payload.buttonId, dropTarget: null });
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", payload.buttonId);
  }, []);

  const dragOverButton = useCallback((e: React.DragEvent, groupId: string, index: number) => {
    if (!snapshot.payload) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // 落点直接取格子索引：移动语义是「占据空位 / 与已有按钮互换」，
    // 不存在「插到某格之前还是之后」的二义性，无需按鼠标位置细分上下半区。
    const cur = snapshot.dropTarget;
    if (cur && cur.groupId === groupId && cur.index === index) return;
    commit({ dropTarget: { groupId, index } });
  }, []);

  const dropOnPanel = useCallback(
    (e: React.DragEvent, groupId: string, count: number) => {
      const from = snapshot.payload;
      if (!from) return;
      e.preventDefault();
      // 落点缓存可能来自别的分组（拖过另一面板但未落在任何格子上），
      // 此时应按当前面板的末尾追加处理，而不是套用别处的索引
      const cached = snapshot.dropTarget;
      const target = cached && cached.groupId === groupId ? cached : { groupId, index: count };
      // 新语义按格子定位（占据 / 互换），移除元素不会引起后续格子前移，
      // 因此不需要再对同组向后移动做索引 -1 的补偿
      commit({ payload: null, draggingId: null, dropTarget: null });
      onMove(from, target);
    },
    [onMove],
  );

  const endDrag = useCallback(() => {
    commit({ payload: null, draggingId: null, dropTarget: null });
  }, []);

  // 拖拽源组件在拖拽过程中卸载（列表重渲染、分组被移除）时 dragend 不会触发，
  // 模块级快照会残留非空 payload。此后悬停任何格子都会 preventDefault 并高亮，
  // 松手时还会用失效的 buttonId 去调用 onMove。卸载时兜底清空。
  useEffect(() => endDrag, [endDrag]);

  return {
    startDrag,
    dragOverButton,
    dropOnPanel,
    endDrag,
    draggingId,
    dropTarget,
  };
}
