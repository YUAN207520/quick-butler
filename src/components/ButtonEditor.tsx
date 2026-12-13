import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ACCENT_LABEL,
  TARGET_KIND_LABEL,
  type Accent,
  type MultiItem,
  type ShortcutButton,
  type SingleKind,
  type TargetKind,
} from "../types/config";
import { KIND_ICON, IconClose, IconFolderOpen, IconPlus, IconTrash } from "./Icons";
import { confirmDialog, isConfirmOpen } from "./ConfirmDialog";
import { probeTarget, launchTarget } from "../lib/ipc";
import { parseArgs, formatArgs } from "../lib/args";
import { useConfigStore } from "../store/configStore";

interface Props {
  mode: "create" | "edit";
  groupId: string;
  button?: ShortcutButton;
  /** 新增时回填的空位（空白占位按钮 id） */
  slotId?: string;
  onClose: () => void;
  onNotify: (kind: "success" | "error" | "info", text: string) => void;
}

const SINGLE_KINDS: SingleKind[] = ["url", "dir", "file", "app"];
const ACCENTS: Accent[] = ["default", "green", "blue", "orange", "purple", "red", "pink", "cyan"];

const emptyButton = (): Omit<ShortcutButton, "id"> => ({
  label: "",
  kind: "url",
  target: "",
  args: [],
  items: [],
  accent: "default",
});

/** 编辑中的成员目标：argsText 用于输入框回显，保存时解析为 args */
interface ItemDraft extends MultiItem {
  argsText: string;
}

const toDraft = (it: MultiItem): ItemDraft => ({
  ...it,
  argsText: formatArgs(it.args ?? []),
});

const fromDraft = (d: ItemDraft): MultiItem => ({
  kind: d.kind,
  target: d.target.trim(),
  args: d.kind === "app" ? parseArgs(d.argsText) : [],
  workDir: d.kind === "app" ? (d.workDir?.trim() || undefined) : undefined,
});

export function ButtonEditor({ mode, groupId, button, slotId, onClose, onNotify }: Props) {
  const addButton = useConfigStore((s) => s.addButton);
  const updateButton = useConfigStore((s) => s.updateButton);
  const removeButton = useConfigStore((s) => s.removeButton);

  const [label, setLabel] = useState(button?.label ?? "");
  const [kind, setKind] = useState<TargetKind>(button?.kind ?? "url");
  const [target, setTarget] = useState(button?.target ?? "");
  const [argsText, setArgsText] = useState(formatArgs(button?.args ?? []));
  const [workDir, setWorkDir] = useState(button?.workDir ?? "");
  const [accent, setAccent] = useState<Accent>(button?.accent ?? "default");
  const [note, setNote] = useState(button?.note ?? "");
  const [items, setItems] = useState<ItemDraft[]>(() =>
    (button?.items ?? []).map(toDraft),
  );
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<{ ok: boolean; message: string } | null>(null);

  const isMultiMode = kind === "multi";

  /**
   * 可选的类型：
   * - 新建按钮：只允许 url / dir / file / app，超级按钮仅限内置的 4 个
   * - 编辑已有的超级按钮：只显示「超级按钮」，不允许降级为普通类型
   */
  const availableKinds: TargetKind[] =
    button?.kind === "multi" ? ["multi"] : SINGLE_KINDS;

  // 从普通类型切到超级按钮时，旧 target 已经不再使用，清掉避免误导
  const prevKindRef = useRef(kind);
  useEffect(() => {
    if (prevKindRef.current !== kind) {
      if (kind === "multi") setTarget("");
      prevKindRef.current = kind;
    }
  }, [kind]);

  const dirty = useMemo(() => {
    const base = button ?? emptyButton();
    // 只比较影响保存结果的字段序列，避免整对象深比较
    const serialize = (it: MultiItem) => {
      const d = fromDraft({ ...it, argsText: formatArgs(it.args ?? []) });
      return [d.kind, d.target, d.args.join("\u0000"), d.workDir ?? ""].join("\u0001");
    };
    const baseItems = (base.items ?? []).map(serialize);
    const curItems = items.map(serialize);
    return (
      label !== base.label ||
      kind !== base.kind ||
      target !== base.target ||
      argsText !== formatArgs(base.args ?? []) ||
      workDir !== (base.workDir ?? "") ||
      accent !== base.accent ||
      note !== (base.note ?? "") ||
      baseItems.length !== curItems.length ||
      baseItems.some((v, i) => v !== curItems[i])
    );
  }, [label, kind, target, argsText, workDir, accent, note, items, button]);

  // 目标变化后清掉旧的校验结果
  useEffect(() => setProbe(null), [target, kind, items]);

  // 启动参数与工作目录只对 app 类型有意义；
  // 切换到其他类型时清空，避免旧数据残留到配置与导出文件里。
  // 超级按钮固定九彩配色，accent 不参与修改。
  const buildPatch = (): Omit<ShortcutButton, "id"> =>
    isMultiMode
      ? {
          label: label.trim() || "未命名按钮",
          kind: "multi",
          target: "",
          args: [],
          workDir: undefined,
          items: items.map(fromDraft),
          accent: "rainbow",
          note: note.trim() || undefined,
        }
      : {
          label: label.trim() || "未命名按钮",
          kind,
          target: target.trim(),
          args: kind === "app" ? parseArgs(argsText) : [],
          workDir: kind === "app" ? (workDir.trim() || undefined) : undefined,
          items: [],
          accent,
          note: note.trim() || undefined,
        };

  const handleSave = () => {
    if (!label.trim()) {
      onNotify("error", "请填写按钮名称");
      return;
    }
    if (isMultiMode) {
      const valid = items.filter((it) => it.target.trim());
      if (valid.length === 0) {
        onNotify("error", "超级按钮至少需要一个已填写目标");
        return;
      }
    }
    if (mode === "create") {
      const ok = addButton(groupId, buildPatch(), slotId);
      if (!ok) {
        onNotify("error", "该分组已满，请先删除按钮或在分组设置中增加列数");
        return;
      }
      onNotify("success", `已新增「${label.trim()}」`);
    } else if (button) {
      updateButton(groupId, button.id, buildPatch());
      onNotify("success", "已保存修改");
    }
    onClose();
  };

  /** 弹出与目标类型匹配的系统选择框；返回 null 表示取消或类型不支持 */
  const pickPath = async (k: SingleKind): Promise<string | null> => {
    if (k === "url") return null;
    try {
      const { open: openDialog } = await import("@tauri-apps/plugin-dialog");
      const picked = await openDialog({
        title: k === "dir" ? "选择目录" : k === "file" ? "选择文件" : "选择可执行程序",
        directory: k === "dir",
        multiple: false,
        filters:
          k === "app"
            ? [{ name: "可执行文件", extensions: ["exe", "bat", "cmd", "lnk"] }]
            : undefined,
      });
      return typeof picked === "string" ? picked : null;
    } catch (e) {
      onNotify("error", `打开选择框失败：${String(e)}`);
      return null;
    }
  };

  const handlePick = async () => {
    if (kind === "multi") return;
    const picked = await pickPath(kind);
    if (picked) setTarget(picked);
  };

  /** 超级按钮：为某一行目标弹出对应的目录/文件/程序选择框 */
  const handlePickItem = async (index: number) => {
    const it = items[index];
    if (!it) return;
    const picked = await pickPath(it.kind);
    if (picked) {
      setItems((prev) =>
        prev.map((p, idx) => (idx === index ? { ...p, target: picked } : p)),
      );
    }
  };

  const probeSeqRef = useRef(0);

  const handleProbe = async () => {
    const seq = ++probeSeqRef.current;
    setProbing(true);
    try {
      // 与真正启动时一致：带上当前填写的参数与工作目录参与校验
      const res = await probeTarget({
        kind,
        target,
        args: kind === "app" ? parseArgs(argsText) : [],
        workDir: kind === "app" ? workDir.trim() || undefined : undefined,
      });
      // 期间用户可能改了目标或重复点击；只接受最新一次请求的结果
      if (seq === probeSeqRef.current) setProbe(res);
    } finally {
      if (seq === probeSeqRef.current) setProbing(false);
    }
  };

  const handleTest = async () => {
    if (isMultiMode) {
      const valid = items.filter((it) => it.target.trim());
      if (valid.length === 0) {
        onNotify("error", "还没有填写任何目标");
        return;
      }
      const results = await Promise.all(
        valid.map((it) => {
          const d = fromDraft(it);
          return launchTarget({
            kind: d.kind,
            target: d.target,
            args: d.args,
            workDir: d.workDir,
          });
        }),
      );
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) onNotify("success", `已打开 ${valid.length} 个目标`);
      else onNotify("error", `${failed.length} 个目标打开失败：${failed[0].message}`);
      return;
    }
    const res = await launchTarget({
      kind,
      target,
      args: parseArgs(argsText),
      workDir: workDir.trim() || undefined,
    });
    onNotify(res.ok ? "success" : "error", res.message);
  };

  const handleDelete = async () => {
    if (!button) return;
    const ok = await confirmDialog(
      `确定删除按钮「${button.label}」？`,
      "删除后该位置会保留为空白按钮，可随时重新填入。",
    );
    if (!ok) return;
    removeButton(groupId, button.id);
    onNotify("info", `已删除「${button.label}」，原位置已留空`);
    onClose();
  };

  const canPick = kind === "dir" || kind === "file" || kind === "app";

  /** 关闭前确认：有未保存改动时二次确认，避免误点丢失输入 */
  const requestClose = useCallback(async () => {
    if (!dirty) {
      onClose();
      return;
    }
    const ok = await confirmDialog("放弃未保存的修改？", "关闭后当前填写的内容将丢失。");
    if (ok) onClose();
  }, [dirty, onClose]);

  // Escape 关闭抽屉：必须走 requestClose 保留二次确认。
  // 确认框自己会处理 Escape，此时不再抢事件，否则会连抽屉一起关掉。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (isConfirmOpen()) return;
      e.stopPropagation();
      void requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);

  return (
    <>
      <div className="drawer-backdrop" onClick={() => void requestClose()} />
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="button-editor-title"
      >
        <div className="drawer-header">
          <span className="drawer-title" id="button-editor-title">
            {mode === "create" ? "新增按钮" : "编辑按钮"}
          </span>
          <button className="drawer-close" onClick={() => void requestClose()} title="关闭">
            <IconClose size={13} />
          </button>
        </div>

        <div className="drawer-body">
          <label className="field">
            <span className="field-label">按钮名称</span>
            <input
              className="input"
              value={label}
              autoFocus
              placeholder="例如：QFile / 项目文档 / Jira"
              onChange={(e) => setLabel(e.target.value)}
              maxLength={40}
            />
          </label>

          <div className="field">
            <span className="field-label">目标类型</span>
            <div className="kind-picker">
              {availableKinds.map((k) => {
                const Icon = KIND_ICON[k];
                return (
                  <button
                    key={k}
                    className={`kind-option${kind === k ? " active" : ""}`}
                    onClick={() => setKind(k)}
                    type="button"
                  >
                    <Icon size={16} />
                    {TARGET_KIND_LABEL[k]}
                  </button>
                );
              })}
            </div>
          </div>

          {!isMultiMode && (
            <div className="field">
              <span className="field-label">
                {kind === "url" ? "网页地址" : kind === "dir" ? "目录路径" : kind === "file" ? "文件路径" : "程序路径"}
              </span>
              <div className="target-row">
                <input
                  className="input"
                  value={target}
                  spellCheck={false}
                  placeholder={
                    kind === "url"
                      ? "https://example.com"
                      : kind === "dir"
                        ? "%USERPROFILE%\\Documents 或 D:\\Projects"
                        : kind === "file"
                          ? "C:\\path\\to\\file.xlsx"
                          : "C:\\Program Files\\App\\app.exe"
                  }
                  onChange={(e) => setTarget(e.target.value)}
                />
                {canPick && (
                  <button className="pick-btn" type="button" onClick={handlePick}>
                    浏览
                  </button>
                )}
              </div>
              <span className="field-hint">
                支持 %USERPROFILE%、%WINDIR%、%USERNAME% 等环境变量。
              </span>
              {probe && (
                <span className={`field-hint ${probe.ok ? "ok" : "error"}`}>
                  {probe.ok ? "✓ " : "✕ "}
                  {probe.message}
                </span>
              )}
            </div>
          )}

          {kind === "app" && (
            <>
              <label className="field">
                <span className="field-label">启动参数（可选）</span>
                <input
                  className="input"
                  value={argsText}
                  spellCheck={false}
                  placeholder={'--profile 默认 或用引号包裹空格："C:\\My Docs"'}
                  onChange={(e) => setArgsText(e.target.value)}
                />
                <span className="field-hint">空格分隔；参数含空格时用双引号包裹。</span>
              </label>
              <label className="field">
                <span className="field-label">工作目录（可选）</span>
                <input
                  className="input"
                  value={workDir}
                  spellCheck={false}
                  placeholder="C:\\Projects"
                  onChange={(e) => setWorkDir(e.target.value)}
                />
              </label>
            </>
          )}

          {isMultiMode && (
            <div className="field">
              <span className="field-label">超级目标（可添加多个，点击时全部打开）</span>
              <span className="field-hint">
                每个目标可以是网页、目录、文件或应用，允许混合。启动时并发打开，互不影响。
              </span>
              <div className="multi-list">
                {items.map((it, i) => {
                  return (
                    <div className="multi-item" key={i}>
                      <div className="multi-item-head">
                        <span className="multi-item-index">{i + 1}</span>
                        <div className="multi-kind-picker">
                          {SINGLE_KINDS.map((k) => {
                            // 每个选项必须用自己类型的图标，否则四项都显示当前类型的图标
                            const KindIcon = KIND_ICON[k];
                            return (
                              <button
                                key={k}
                                type="button"
                                className={`multi-kind${it.kind === k ? " active" : ""}`}
                                title={TARGET_KIND_LABEL[k]}
                                onClick={() =>
                                  setItems((prev) =>
                                    prev.map((p, idx) => (idx === i ? { ...p, kind: k } : p)),
                                  )
                                }
                              >
                                <KindIcon size={13} />
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          className="multi-item-del"
                          title="移除该目标"
                          onClick={() => setItems((prev) => prev.filter((_, idx) => idx !== i))}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                      <div className="multi-item-target">
                        <input
                          className="input"
                          value={it.target}
                          spellCheck={false}
                          placeholder={
                            it.kind === "url"
                              ? "https://example.com"
                              : it.kind === "dir"
                                ? "D:\\Projects"
                                : it.kind === "file"
                                  ? "C:\\path\\to\\file.xlsx"
                                  : "C:\\Program Files\\App\\app.exe"
                          }
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((p, idx) =>
                                idx === i ? { ...p, target: e.target.value } : p,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          className="multi-item-pick"
                          title={it.kind === "url" ? "网页链接无需浏览" : "浏览选择"}
                          disabled={it.kind === "url"}
                          onClick={() => void handlePickItem(i)}
                        >
                          <IconFolderOpen size={12} />
                        </button>
                      </div>
                      {it.kind === "app" && (
                        <input
                          className="input multi-item-sub"
                          value={it.argsText}
                          spellCheck={false}
                          placeholder="启动参数（可选），空格分隔"
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((p, idx) =>
                                idx === i ? { ...p, argsText: e.target.value } : p,
                              ),
                            )
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <button
                type="button"
                className="tool-btn multi-add"
                onClick={() =>
                  setItems((prev) => [
                    ...prev,
                    {
                      kind: "url",
                      target: "",
                      args: [],
                      argsText: "",
                      workDir: undefined,
                    },
                  ])
                }
              >
                <IconPlus size={12} />
                添加一个目标
              </button>
            </div>
          )}

          <div className="field">
            <span className="field-label">按钮颜色</span>
            {isMultiMode ? (
              <>
                <span className="field-hint">超级按钮固定使用九彩背景色，不可更改。</span>
                <div className="accent-picker">
                  <span className="accent-swatch rainbow selected" title="九彩（超级按钮专用）">
                    ✓
                  </span>
                </div>
              </>
            ) : (
              <>
                <span className="field-hint">
                  {kind === "app"
                    ? "电脑应用类按钮默认使用橙青渐变底色，也可自行指定颜色。"
                    : "默认无底色；可按需为按钮添加一种颜色。"}
                </span>
                <div className="accent-picker">
                  {ACCENTS.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={`accent-swatch ${a}${accent === a ? " selected" : ""}`}
                      title={
                        a === "default"
                          ? kind === "app"
                            ? "默认（应用按钮为橙青渐变）"
                            : "默认（灰白，无底色）"
                          : ACCENT_LABEL[a]
                      }
                      onClick={() => setAccent(a)}
                    >
                      {accent === a && a !== "default" ? "✓" : null}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <label className="field">
            <span className="field-label">备注（可选）</span>
            <input
              className="input"
              value={note}
              placeholder="用途说明，会出现在按钮悬浮提示里"
              onChange={(e) => setNote(e.target.value)}
              maxLength={200}
            />
          </label>

          <div className="field">
            <button
              className="tool-btn"
              type="button"
              onClick={handleTest}
              disabled={isMultiMode ? items.every((it) => !it.target.trim()) : !target.trim()}
            >
              <IconPlus size={12} />
              {isMultiMode ? "立即测试打开全部目标" : "立即测试打开"}
            </button>
          </div>
        </div>

        <div className="drawer-footer">
          {mode === "edit" && (
            <button className="tool-btn" onClick={handleDelete} title="删除此按钮">
              <IconTrash size={13} />
              删除
            </button>
          )}
          <div className="spacer" />
          {dirty && <span className="save-indicator">未保存</span>}
          {!isMultiMode && (
            <button className="tool-btn" onClick={handleProbe} disabled={probing || !target.trim()}>
              {probing ? "校验中…" : "校验"}
            </button>
          )}
          <button className="tool-btn primary" onClick={handleSave}>
            {mode === "create" ? "添加" : "保存"}
          </button>
        </div>
      </aside>
    </>
  );
}