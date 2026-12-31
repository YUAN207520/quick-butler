import { memo, useMemo } from "react";
import type { ShortcutButton } from "../types/config";
import { IconPlus } from "./Icons";
import { CONTEXT_ICONS, openContextMenu } from "./ContextMenu";

type Props = {
  button: ShortcutButton;
  groupId: string;
  index: number;
  editing: boolean;
  /** 搜索过滤时空格与原始索引不再对应，禁用拖拽避免落点错位 */
  sortable: boolean;
  dragging: boolean;
  dropTargetIndex: number | null;
  canPaste: boolean;
  onLaunch: (group: string, button: ShortcutButton) => void;
  onEdit: (group: string, button: ShortcutButton) => void;
  onCopy: (group: string, button: ShortcutButton) => void;
  onPasteHere: (group: string, button: ShortcutButton) => void;
  onDelete: (group: string, button: ShortcutButton) => void;
  onDragStart: (
    e: React.DragEvent,
    payload: { groupId: string; buttonId: string; index: number },
  ) => void;
  onDragOver: (e: React.DragEvent, groupId: string, index: number) => void;
  onDragEnd: () => void;
};

export const ShortcutTile = memo(function ShortcutTile({
  button,
  groupId,
  index,
  editing,
  sortable,
  dragging,
  dropTargetIndex,
  canPaste,
  onLaunch,
  onEdit,
  onCopy,
  onPasteHere,
  onDelete,
  onDragStart,
  onDragOver,
  onDragEnd,
}: Props) {
  // 超级按钮固定九彩；电脑应用类按钮默认橙青渐变；用户显式选的颜色优先
  const accent: string =
    button.kind === "multi"
      ? "rainbow"
      : button.accent !== "default"
        ? button.accent
        : button.kind === "app"
          ? "app"
          : "";
  const accentClass = accent ? `accent-${accent}` : "";

  // 拖拽落点指示：高亮整个目标格子（占据 / 互换都是整格语义，不再区分插入线）
  const dropClass = dropTargetIndex === index ? "drop-target" : "";

  const className = [
    "shortcut",
    accentClass,
    editing ? "editing" : "",
    dragging ? "dragging" : "",
    dropClass,
  ]
    .filter(Boolean)
    .join(" ");

  const menuItems = useMemo(
    () => [
      {
        id: "edit",
        label: "编辑",
        icon: CONTEXT_ICONS.edit,
        onSelect: () => onEdit(groupId, button),
      },
      {
        id: "copy",
        label: "复制",
        icon: CONTEXT_ICONS.copy,
        onSelect: () => onCopy(groupId, button),
      },
      {
        id: "paste",
        label: "粘贴到此",
        icon: CONTEXT_ICONS.paste,
        disabled: !canPaste,
        onSelect: () => onPasteHere(groupId, button),
      },
      {
        id: "delete",
        label: "删除",
        icon: CONTEXT_ICONS.delete,
        danger: true,
        onSelect: () => onDelete(groupId, button),
      },
    ],
    [button, groupId, canPaste, onEdit, onCopy, onPasteHere, onDelete],
  );

  return (
    <div
      className={className}
      role="button"
      tabIndex={0}
      // 读屏播报简洁名称；完整信息（目标/备注）由 title 承载
      aria-label={`${button.label}${button.kind === "multi" ? "（超级按钮）" : ""}`}
      title={
        editing
          ? `编辑：${button.label}`
          : button.kind === "multi"
            ? `${button.label}\n超级按钮：一次打开 ${button.items.filter((i) => i.target.trim()).length} 个目标${button.note ? `\n${button.note}` : ""}`
            : `${button.label}\n${button.target || "未配置目标"}`
      }
      draggable={editing && sortable}
      onClick={() => (editing ? onEdit(groupId, button) : onLaunch(groupId, button))}
      onContextMenu={(e) => {
        e.preventDefault();
        // 右键菜单属于编辑能力，非编辑模式不提供
        if (!editing) return;
        openContextMenu(e.clientX, e.clientY, menuItems);
      }}
      onKeyDown={(e) => {
        // 输入法组合期间的 Enter/Space 属于候选词上屏，不应触发启动
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (editing) onEdit(groupId, button);
          else onLaunch(groupId, button);
        }
      }}
      onDragStart={(e) => onDragStart(e, { groupId, buttonId: button.id, index })}
      onDragOver={(e) => onDragOver(e, groupId, index)}
      onDragEnd={onDragEnd}
    >
      <span className="shortcut-label">{button.label}</span>
    </div>
  );
});

/**
 * 空白占位按钮：保持网格完整。
 * 编辑模式下显示「+」并可点击新增；非编辑模式下只作为空占位，
 * 但支持右键菜单，且双击可直接打开该空位的新增抽屉（不切换编辑模式）。
 */
export function BlankTile({
  fillable = false,
  highlighted = false,
  onClick,
  onDoubleClick,
  onDragOver,
  onDrop,
  onContextMenu,
}: {
  fillable?: boolean;
  /** 是否为当前拖拽落点（整格高亮） */
  highlighted?: boolean;
  onClick?: () => void;
  /** 非编辑模式下双击空白格：直接打开该空位的新增抽屉 */
  onDoubleClick?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  if (!fillable) {
    // 非编辑模式：不显示 +，仅保留右键菜单与双击新增入口。
    // 绑定了交互入口时不能标记 aria-hidden，否则可交互元素对读屏不可见
    const interactive = Boolean(onContextMenu || onDoubleClick);
    return (
      <div
        className={`shortcut-blank${highlighted ? " drop-target" : ""}${interactive ? " contextable" : ""}`}
        aria-hidden={interactive ? undefined : true}
        title={onDoubleClick ? "双击新增按钮" : undefined}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onDragOver={onDragOver}
        onDrop={onDrop}
      />
    );
  }
  return (
    <button
      className={`shortcut-blank fillable${highlighted ? " drop-target" : ""}`}
      title="点击新增按钮 / 右键更多操作"
      onClick={onClick}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onContextMenu={onContextMenu}
      type="button"
    >
      <IconPlus size={11} />
    </button>
  );
}
