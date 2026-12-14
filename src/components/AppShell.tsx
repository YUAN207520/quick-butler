import { useCallback, useEffect, useMemo, useState } from "react";
import type { ShortcutButton } from "../types/config";
import { Banner } from "./Banner";
import { GroupPanel } from "./GroupPanel";
import { SearchBox } from "./SearchBox";
import { Titlebar } from "./Titlebar";
import {
  IconCheck,
  IconDownload,
  IconEdit,
  IconFolderOpen,
  IconInfo,
  IconPower,
  IconUpload,
} from "./Icons";
import { useConfigStore, useEditStore, useSearchStore } from "../store/configStore";
import { ButtonEditor } from "./ButtonEditor";
import { AboutDialog } from "./AboutDialog";
import { useContextMenu } from "./ContextMenu";
import { getAutostart, openAppFolder, setAutostart } from "../lib/ipc";

/** 待新增按钮的目标：分组与可选的空位 */
export interface NewButtonTarget {
  groupId: string;
  slotId?: string;
}

interface Props {
  onLaunch: (groupId: string, button: ShortcutButton) => void;
  onDelete: (groupId: string, button: ShortcutButton) => void;
  onNotify: (kind: "success" | "error" | "info", text: string) => void;
  onExport: () => void;
  onImport: () => void;
  newButtonGroup: NewButtonTarget | null;
  setNewButtonGroup: (target: NewButtonTarget | null) => void;
}

export function AppShell({
  onLaunch,
  onDelete,
  onNotify,
  onExport,
  onImport,
  newButtonGroup,
  setNewButtonGroup,
}: Props) {
  const config = useConfigStore((s) => s.config);
  const loaded = useConfigStore((s) => s.loaded);
  const saveState = useConfigStore((s) => s.saveState);
  const retrySave = useConfigStore((s) => s.retrySave);

  const editing = useEditStore((s) => s.editing);
  const toggle = useEditStore((s) => s.toggle);
  const editingButtonId = useEditStore((s) => s.editingButtonId);
  const editingGroupId = useEditStore((s) => s.editingGroupId);
  const openButtonEditor = useEditStore((s) => s.openButtonEditor);
  const closeEditor = useEditStore((s) => s.closeEditor);
  const query = useSearchStore((s) => s.query);

  // 退出编辑模式时关闭所有编辑抽屉，避免非编辑模式下仍停留在抽屉里
  useEffect(() => {
    if (editing) return;
    closeEditor();
    setNewButtonGroup(null);
    // 已展开的右键菜单同样属于编辑态，一并收起
    useContextMenu.getState().hide();
  }, [editing, closeEditor, setNewButtonGroup]);

  /** 开机自启动状态：进入编辑模式时重新查询 */
  const [autostart, setAutostartState] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  useEffect(() => {
    if (!editing) return;
    // 快速反复进出编辑模式时，先发的请求可能后返回并覆盖较新结果，
    // 用一个失效标志丢弃过期响应
    let stale = false;
    void getAutostart().then((v) => {
      if (!stale) setAutostartState(v);
    });
    return () => {
      stale = true;
    };
  }, [editing]);

  const handleToggleAutostart = useCallback(async () => {
    const next = !autostart;
    const res = await setAutostart(next);
    if (res.ok) {
      setAutostartState(next);
      onNotify("success", res.message);
    } else {
      onNotify("error", res.message);
    }
  }, [autostart, onNotify]);

  const handleOpenFolder = useCallback(async () => {
    const res = await openAppFolder();
    if (!res.ok) onNotify("error", res.message);
  }, [onNotify]);

  /** 打开按钮编辑器（需保持引用稳定，避免全部按钮重渲染） */
  const handleEditButton = useCallback(
    (gid: string, b: ShortcutButton) => openButtonEditor(gid, b.id),
    [openButtonEditor],
  );

  /** 在指定空位新增按钮 */
  const handleAddTo = useCallback(
    (gid: string, slotId?: string) => setNewButtonGroup({ groupId: gid, slotId }),
    [setNewButtonGroup],
  );

  /** 分组按「列数」比例分配宽度，保证各分组内按钮宽度一致。
   * 依赖列数而非 groups 引用：按钮增删改不触发网格样式重算。 */
  const columnsKey = config.groups.map((g) => Math.max(1, g.columns)).join(",");
  const gridStyle = useMemo(
    () => ({
      gridTemplateColumns: columnsKey
        .split(",")
        .map((w) => `minmax(0, ${w}fr)`)
        .join(" "),
    }),
    [columnsKey],
  );

  const editingButton = useMemo(() => {
    if (!editingButtonId || !editingGroupId) return undefined;
    return config.groups
      .find((g) => g.id === editingGroupId)
      ?.buttons.find((b) => b.id === editingButtonId);
  }, [editingButtonId, editingGroupId, config.groups]);

  const saveLabel =
    saveState === "saving"
      ? "保存中…"
      : saveState === "saved"
        ? "已保存"
        : saveState === "error"
          ? "保存失败"
          : saveState === "dirty"
            ? "未保存"
            : "";

  return (
    <div className="app-shell">
      <Titlebar />
      <Banner />

      <div className="toolbar">
        <SearchBox />
        <div className="toolbar-spacer" />

        <span className={`save-indicator${saveState === "error" ? " error" : ""}`}>
          {saveState === "saved" && <IconCheck size={12} />}
          {saveLabel}
          {saveState === "error" && (
            <button
              className="save-retry"
              onClick={() => void retrySave()}
              title="重新尝试保存配置"
              type="button"
            >
              重试
            </button>
          )}
        </span>

        {editing && (
          <>
            <button className="tool-btn" onClick={onImport} title="从 JSON 文件导入配置">
              <IconUpload size={13} />
              导入
            </button>
            <button className="tool-btn" onClick={onExport} title="导出配置到 JSON 文件">
              <IconDownload size={13} />
              导出
            </button>
            <button
              className={`tool-btn${autostart ? " active" : ""}`}
              onClick={handleToggleAutostart}
              title={autostart ? "点击关闭开机自启动" : "点击开启开机自启动"}
            >
              <IconPower size={13} />
              {autostart ? "已开机自启" : "开机自启"}
            </button>
            <button className="tool-btn" onClick={handleOpenFolder} title="打开软件所在文件夹">
              <IconFolderOpen size={13} />
              软件路径
            </button>
          </>
        )}

        <button
          className="tool-btn"
          onClick={() => setAboutOpen(true)}
          title="关于快捷管家：版本信息、开源说明与更新检查"
        >
          <IconInfo size={13} />
          关于
        </button>

        <button
          className={`tool-btn${editing ? " active" : ""}`}
          onClick={toggle}
          title={editing ? "完成编辑" : "进入编辑模式"}
        >
          {editing ? <IconCheck size={13} /> : <IconEdit size={13} />}
          {editing ? "完成编辑" : "编辑模式"}
        </button>
      </div>

      <div className="groups-scroll">
        {loaded ? (
          <div className="groups-grid" style={gridStyle}>
            {config.groups.map((group, groupIndex) => (
              <GroupPanel
                key={group.id}
                group={group}
                tone={groupIndex % 4}
                query={query}
                editing={editing}
                onLaunch={onLaunch}
                onEdit={handleEditButton}
                onDelete={onDelete}
                addButtonTo={handleAddTo}
                onNotify={onNotify}
              />
            ))}
          </div>
        ) : (
          <div className="empty-hint">正在加载配置…</div>
        )}
      </div>

      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} onNotify={onNotify} />}

      {newButtonGroup && (
        <ButtonEditor
          // key 必须随目标变化：否则切换到另一个空位时组件实例复用，
          // useState 只在首次挂载初始化，会残留上一个按钮的表单内容
          key={`create-${newButtonGroup.groupId}-${newButtonGroup.slotId ?? "auto"}`}
          mode="create"
          groupId={newButtonGroup.groupId}
          slotId={newButtonGroup.slotId}
          onClose={() => setNewButtonGroup(null)}
          onNotify={onNotify}
        />
      )}

      {editingButtonId && editingGroupId && editingButton && (
        <ButtonEditor
          key={`edit-${editingGroupId}-${editingButton.id}`}
          mode="edit"
          groupId={editingGroupId}
          button={editingButton}
          onClose={closeEditor}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
