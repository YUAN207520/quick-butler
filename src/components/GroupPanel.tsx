import { memo, useCallback, useMemo, useState } from "react";
import {
  MAX_GROUP_TITLE_LEN,
  groupCapacity,
  isPlaceholder,
  realButtonCount,
  type ShortcutButton,
  type ShortcutGroup,
} from "../types/config";
import { ShortcutTile, BlankTile } from "./ShortcutTile";
import { CONTEXT_ICONS, openContextMenu } from "./ContextMenu";
import { useButtonDrag } from "../hooks/useButtonDrag";
import { useConfigStore } from "../store/configStore";

interface Props {
  group: ShortcutGroup;
  /** 面板配色序号（0~3），不同分组使用不同的淡彩背景 */
  tone: number;
  query: string;
  editing: boolean;
  onLaunch: (groupId: string, button: ShortcutButton) => void;
  onEdit: (groupId: string, button: ShortcutButton) => void;
  onDelete: (groupId: string, button: ShortcutButton) => void;
  addButtonTo: (groupId: string, slotId?: string) => void;
  onNotify: (kind: "success" | "error" | "info", text: string) => void;
}

/** 搜索时禁止作为落点（保持稳定引用，避免破坏 memo） */
const noopDragOver = () => {};

/**
 * 分组面板：列数由 group.columns 决定，行数固定 GROUP_ROWS。
 * 未填满的位置渲染空白按钮，保持网格整齐。
 */
export const GroupPanel = memo(function GroupPanel({
  group,
  tone,
  query,
  editing,
  onLaunch,
  onEdit,
  onDelete,
  addButtonTo,
  onNotify,
}: Props) {
  const moveButton = useConfigStore((s) => s.moveButton);
  const copyButton = useConfigStore((s) => s.copyButton);
  const pasteButton = useConfigStore((s) => s.pasteButton);
  const renameGroup = useConfigStore((s) => s.renameGroup);
  const hasClipboard = useConfigStore((s) => s.clipboard !== null);

  /** 编辑模式下双击分组名进入重命名 */
  const [titleDraft, setTitleDraft] = useState<string | null>(null);

  const commitTitle = () => {
    if (titleDraft === null) return;
    const next = titleDraft.trim();
    if (next && next !== group.title) renameGroup(group.id, next);
    setTitleDraft(null);
  };

  const capacity = groupCapacity(group);

  const handleMove = useCallback(
    (
      from: { groupId: string; buttonId: string; index: number },
      to: { groupId: string; index: number },
    ) => {
      const ok = moveButton(from.groupId, from.buttonId, to.groupId, to.index);
      if (!ok) {
        // 失败有两种可能：目标分组已满，或拖拽源已失效（拖拽中途列表被重建）。
        // 后者不是「满了」，报容量提示会误导用户。
        const targetGroup = useConfigStore
          .getState()
          .config.groups.find((g) => g.id === to.groupId);
        const sourceExists = useConfigStore
          .getState()
          .config.groups.some(
            (g) => g.id === from.groupId && g.buttons.some((b) => b.id === from.buttonId),
          );
        if (!sourceExists) return;
        const title = targetGroup?.title ?? group.title;
        const cap = targetGroup ? groupCapacity(targetGroup) : capacity;
        onNotify("error", `「${title}」已满（${cap} 个），无法移入`);
      }
    },
    [moveButton, onNotify, group.title, capacity],
  );

  const { startDrag, dragOverButton, dropOnPanel, endDrag, draggingId, dropTarget } = useButtonDrag(
    handleMove,
    group.id,
  );

  const visible = useMemo(() => {
    if (!query.trim()) return group.buttons;
    const q = query.trim().toLowerCase();
    return group.buttons.filter(
      (b) =>
        !isPlaceholder(b) &&
        (b.label.toLowerCase().includes(q) ||
          b.target.toLowerCase().includes(q) ||
          (b.note ?? "").toLowerCase().includes(q) ||
          // 超级按钮的成员目标也要参与搜索，否则搜路径找不到它
          b.items.some((it) => it.target.toLowerCase().includes(q))),
    );
  }, [group.buttons, query]);

  /** 按钮 id → 原始位置索引，避免渲染时逐个 findIndex 造成 O(n²) */
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    group.buttons.forEach((b, i) => map.set(b.id, i));
    return map;
  }, [group.buttons]);

  const isSearching = query.trim().length > 0;
  // 占位按钮本身也作为格子渲染，只有未占满容量时才补空白
  const blanks = isSearching ? 0 : Math.max(0, capacity - group.buttons.length);
  const realCount = realButtonCount(group);
  const hasSlot = group.buttons.some((b) => isPlaceholder(b)) || group.buttons.length < capacity;
  const isFull = !hasSlot;

  const handleAdd = useCallback(
    (slotId?: string) => {
      if (!slotId && isFull) {
        onNotify("error", `「${group.title}」已满（${capacity} 个），请先删除一个按钮再新增`);
        return;
      }
      addButtonTo(group.id, slotId);
    },
    [isFull, onNotify, group.title, capacity, addButtonTo, group.id],
  );

  /** 复制到内部剪贴板 */
  const handleCopy = useCallback(
    (_g: string, b: ShortcutButton) => {
      const ok = copyButton(group.id, b.id);
      if (ok) onNotify("info", `已复制「${b.label}」`);
    },
    [copyButton, group.id, onNotify],
  );

  /** 粘贴剪贴板按钮到指定格子 */
  const handlePasteHere = useCallback(
    (_g: string, b: ShortcutButton) => {
      const ok = pasteButton(group.id, b.id);
      if (!ok) onNotify("error", "剪贴板为空，或该位置无法粘贴");
    },
    [pasteButton, group.id, onNotify],
  );

  /** 搜索时不渲染占位与空白格，避免结果被空位稀释 */
  const showPlaceholders = !isSearching;

  return (
    <section
      className={`group-panel tone-${tone}`}
      style={{ ["--group-cols" as string]: group.columns }}
      aria-label={group.title}
      onDragOver={(e) => {
        // 搜索态下按钮经过过滤，索引与真实位置不对应，禁止作为落点
        if (!editing || isSearching) return;
        e.preventDefault();
      }}
      onDrop={(e) => {
        if (!editing || isSearching) return;
        dropOnPanel(e, group.id, group.buttons.length);
      }}
    >
      <div className="group-tab">
        {titleDraft !== null ? (
          <input
            className="group-tab-input"
            value={titleDraft}
            maxLength={MAX_GROUP_TITLE_LEN}
            autoFocus
            spellCheck={false}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              // 输入法组合中的 Enter 是候选词上屏，不提交重命名
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                commitTitle();
              } else if (e.key === "Escape") {
                setTitleDraft(null);
              }
            }}
          />
        ) : (
          <span
            className={`group-tab-title${editing ? " editable" : ""}`}
            title={editing ? "双击重命名分组" : group.title}
            onDoubleClick={() => {
              if (editing) setTitleDraft(group.title);
            }}
          >
            {group.title}
          </span>
        )}
        <span className="group-count">
          {realCount}/{capacity}
        </span>
      </div>

      <div className={`group-body${isSearching ? " searching" : ""}`}>
        {visible.map((button) => {
          const originalIndex = indexById.get(button.id) ?? 0;
          if (isPlaceholder(button)) {
            if (!showPlaceholders) return null;
            return (
              <BlankTile
                key={button.id}
                fillable={editing}
                highlighted={dropTarget?.groupId === group.id && dropTarget.index === originalIndex}
                onClick={() => handleAdd(button.id)}
                // 非编辑模式双击空白格：直接打开该位置的新增抽屉（不切换编辑模式）
                onDoubleClick={editing ? undefined : () => handleAdd(button.id)}
                onDragOver={(e) => {
                  if (!editing) return;
                  dragOverButton(e, group.id, originalIndex);
                }}
                onDrop={(e) => {
                  if (!editing) return;
                  e.preventDefault();
                  e.stopPropagation();
                  dropOnPanel(e, group.id, originalIndex);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  // 与 ShortcutTile 一致：非编辑模式不提供增删改能力
                  if (!editing) return;
                  openContextMenu(e.clientX, e.clientY, [
                    {
                      id: "add",
                      label: "新增按钮",
                      icon: CONTEXT_ICONS.add,
                      onSelect: () => handleAdd(button.id),
                    },
                    {
                      id: "paste",
                      label: "粘贴到此",
                      icon: CONTEXT_ICONS.paste,
                      disabled: !hasClipboard,
                      onSelect: () => {
                        const ok = pasteButton(group.id, button.id);
                        if (!ok) onNotify("error", "剪贴板为空，或该位置无法粘贴");
                      },
                    },
                  ]);
                }}
              />
            );
          }
          return (
            <ShortcutTile
              key={button.id}
              button={button}
              groupId={group.id}
              index={originalIndex}
              editing={editing}
              sortable={!isSearching}
              dragging={draggingId === button.id}
              dropTargetIndex={
                !isSearching && dropTarget && dropTarget.groupId === group.id
                  ? dropTarget.index
                  : null
              }
              onLaunch={onLaunch}
              onEdit={onEdit}
              onCopy={handleCopy}
              onPasteHere={handlePasteHere}
              canPaste={hasClipboard}
              onDelete={onDelete}
              onDragStart={startDrag}
              // 搜索时按钮经过过滤，index 与真实位置不对应，禁止作为落点
              onDragOver={isSearching ? noopDragOver : dragOverButton}
              onDragEnd={endDrag}
            />
          );
        })}

        {/* 尾部补齐的空白格：同样作为拖拽落点，索引接在已有按钮之后 */}
        {Array.from({ length: blanks }).map((_, i) => {
          const slotIndex = group.buttons.length + i;
          return (
            <BlankTile
              key={`blank-${slotIndex}`}
              fillable={editing}
              highlighted={dropTarget?.groupId === group.id && dropTarget.index === slotIndex}
              onClick={() => handleAdd()}
              // 非编辑模式双击空白格：直接打开该位置的新增抽屉（不切换编辑模式）
              onDoubleClick={editing ? undefined : () => handleAdd()}
              onDragOver={(e) => {
                if (!editing) return;
                dragOverButton(e, group.id, slotIndex);
              }}
              onDrop={(e) => {
                if (!editing) return;
                e.preventDefault();
                e.stopPropagation();
                dropOnPanel(e, group.id, slotIndex);
              }}
            />
          );
        })}

        {visible.length === 0 && isSearching && <div className="empty-hint">没有匹配的按钮</div>}
      </div>
    </section>
  );
});
