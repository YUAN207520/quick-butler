import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ACCENT_LABEL,
  MAX_BUTTON_LABEL_LEN,
  MAX_BUTTON_NOTE_LEN,
  MAX_TARGET_LEN,
  MAX_ARG_LEN,
  MAX_ARGS,
  MAX_WORK_DIR_LEN,
  TARGET_KIND_LABEL,
  type Accent,
  type ShortcutButton,
  type SingleKind,
  type TargetKind,
} from "../types/config";
import { KIND_ICON, IconClose, IconPlay, IconTrash } from "./Icons";
import { confirmDialog, isConfirmOpen } from "./ConfirmDialog";
import { isTopEscOwner, pushEscOwner, removeEscOwner } from "../lib/escStack";
import {
  SINGLE_KINDS,
  SuperItemsEditor,
  fromDraft,
  toDraft,
  type ItemDraft,
} from "./SuperItemsEditor";
import { probeTarget, launchTarget, launchMultiTargets } from "../lib/ipc";
import { parseArgs, formatArgs, validateLaunchArgs, validateTarget } from "../lib/args";
import { useFocusTrap } from "../hooks/useFocusTrap";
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

const ACCENTS: Accent[] = ["default", "green", "blue", "orange", "purple", "red", "pink", "cyan"];

const emptyButton = (): Omit<ShortcutButton, "id"> => ({
  label: "",
  kind: "url",
  target: "",
  args: [],
  items: [],
  launchGapMs: 0,
  accent: "default",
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
  const [items, setItems] = useState<ItemDraft[]>(() => (button?.items ?? []).map(toDraft));
  const [launchGapMs, setLaunchGapMs] = useState(button?.launchGapMs ?? 0);
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<{ ok: boolean; message: string } | null>(null);

  const isMultiMode = kind === "multi";

  /**
   * 可选的类型：
   * - 新建按钮：只允许 url / dir / file / app，超级按钮仅限内置的 4 个
   * - 编辑已有的超级按钮：只显示「超级按钮」，不允许降级为普通类型
   */
  const availableKinds: TargetKind[] = button?.kind === "multi" ? ["multi"] : SINGLE_KINDS;

  // 从普通类型切到超级按钮时，旧 target 已经不再使用，清掉避免误导；
  // 同时清掉上一次的校验结果，避免类型/目标已变但提示仍是旧结论
  const changeKind = (next: TargetKind) => {
    if (next === kind) return;
    setKind(next);
    setProbe(null);
    if (next === "multi") setTarget("");
  };

  const dirty = useMemo(() => {
    const base = button ?? emptyButton();
    // 只比较影响保存结果的字段序列，避免整对象深比较。
    // 必须解析 argsText 而非读 it.args：成员行编辑时只有 argsText 会更新，
    // it.args 仍是打开编辑器时的旧值，用旧值比较会漏掉「仅改启动参数」的改动。
    const serialize = (kind: SingleKind, target: string, argsText: string, workDir?: string) => {
      // fromDraft 只取 kind/target/argsText/workDir，args 字段不参与解析
      const parsed = fromDraft({ kind, target, args: [], argsText, workDir });
      return [parsed.kind, parsed.target, parsed.args.join("\u0000"), parsed.workDir ?? ""].join(
        "\u0001",
      );
    };
    const baseItems = (base.items ?? [])
      .filter((it) => it.target.trim())
      .map((it) => serialize(it.kind, it.target, formatArgs(it.args ?? []), it.workDir));
    // 与 buildPatch 保持一致：空目标行不会保存，也不应计入改动比较
    const curItems = items
      .filter((it) => it.target.trim())
      .map((it) => serialize(it.kind, it.target, it.argsText, it.workDir));
    return (
      // 与 buildPatch 的 trim 口径一致：只在名称前后加空白不算改动，
      // 否则关闭时会多弹一次「放弃未保存的修改」确认框
      label.trim() !== base.label.trim() ||
      kind !== base.kind ||
      target !== base.target ||
      // 比较解析结果而非原始文本：`--x  --y` 改成 `--x --y` 得到相同的参数，
      // 不该被判定为「有未保存修改」而多弹一次放弃确认框
      parseArgs(argsText).join("\u0001") !== (base.args ?? []).join("\u0001") ||
      workDir !== (base.workDir ?? "") ||
      accent !== base.accent ||
      note !== (base.note ?? "") ||
      launchGapMs !== (base.launchGapMs ?? 0) ||
      baseItems.length !== curItems.length ||
      baseItems.some((v, i) => v !== curItems[i])
    );
  }, [label, kind, target, argsText, workDir, accent, note, launchGapMs, items, button]);

  // 目标或类型变化后清掉旧的校验结果：probe 只对产生它的目标有效
  const touchTarget = (v: string) => {
    setTarget(v);
    setProbe(null);
  };

  /** 超级目标列表的任何编辑都会改变实际启动内容，旧校验结果同样失效 */
  const editItems = (updater: (prev: ItemDraft[]) => ItemDraft[]) => {
    setItems(updater);
    setProbe(null);
  };

  // 启动参数与工作目录也参与校验请求，改动后旧结果同样失效
  const touchArgs = (v: string) => {
    setArgsText(v);
    setProbe(null);
  };

  const touchWorkDir = (v: string) => {
    setWorkDir(v);
    setProbe(null);
  };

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
          // 只保留已填写目标的行：空行留在配置里会让悬浮提示的计数
          // 与编辑器行数对不上，用户会以为成员丢了
          items: items.filter((it) => it.target.trim()).map(fromDraft),
          launchGapMs,
          accent: "rainbow",
          note: note.trim() || undefined,
        }
      : {
          label: label.trim() || "未命名按钮",
          kind,
          target: target.trim(),
          args: kind === "app" ? parseArgs(argsText) : [],
          workDir: kind === "app" ? workDir.trim() || undefined : undefined,
          items: [],
          launchGapMs: 0,
          accent,
          note: note.trim() || undefined,
        };

  /** 保存/测试前统一校验参数与工作目录：与后端同一上限，避免「保存成功、运行才报错」 */
  const checkLaunchLimits = (): boolean => {
    if (isMultiMode) {
      for (const it of items) {
        const d = fromDraft(it);
        const lenMsg = validateTarget(d.target);
        if (lenMsg) {
          onNotify("error", `目标「${d.target.slice(0, 20)}…」：${lenMsg}`);
          return false;
        }
        const msg = validateLaunchArgs(d.args, d.workDir);
        if (msg) {
          onNotify("error", `目标「${d.target || "未填写"}」：${msg}`);
          return false;
        }
      }
      return true;
    }
    // 普通按钮：目标串同样要限长，避免超长粘贴写进配置后在启动时被系统拒绝
    const targetMsg = validateTarget(buildPatch().target);
    if (targetMsg) {
      onNotify("error", targetMsg);
      return false;
    }
    const msg = validateLaunchArgs(
      kind === "app" ? parseArgs(argsText) : [],
      kind === "app" ? workDir.trim() || undefined : undefined,
    );
    if (msg) {
      onNotify("error", msg);
      return false;
    }
    return true;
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
    if (!checkLaunchLimits()) return;
    if (mode === "create") {
      const ok = addButton(groupId, buildPatch(), slotId);
      if (!ok) {
        onNotify("error", "该分组已满，请先删除一个按钮再新增");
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
    if (picked) touchTarget(picked);
  };

  /**
   * 超级按钮：为某一行目标弹出对应的目录/文件/程序选择框。
   * 用 uid 而非行号定位：原生对话框打开期间用户仍可增删行，索引会错位，
   * 从而导致选中的路径被写进别的行。
   */
  const handlePickItem = async (uid: string) => {
    const it = items.find((p) => p.uid === uid);
    if (!it) return;
    const picked = await pickPath(it.kind);
    if (picked) {
      editItems((prev) => prev.map((p) => (p.uid === uid ? { ...p, target: picked } : p)));
    }
  };

  const probeSeqRef = useRef(0);

  const handleProbe = async () => {
    // 「校验」按钮只在单目标模式下渲染，multi 时不会有入口；
    // 这里再显式挡一次，同时把 kind 收窄成 SingleKind
    if (isMultiMode) return;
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
      if (!checkLaunchLimits()) return;
      // 必须与正式点击走同一条路径：测试若并发启动，用户会以为
      // 「测试通过」但实际点击是间隔启动（或反过来），启动间隔设置形同虚设。
      const results = await launchMultiTargets(
        valid.map((it) => {
          const d = fromDraft(it);
          return { kind: d.kind, target: d.target, args: d.args, workDir: d.workDir };
        }),
        launchGapMs,
      );
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) onNotify("success", `已打开 ${valid.length} 个目标`);
      else
        onNotify("error", `${failed.length} 个目标打开失败：${failed[0]?.message ?? "未知错误"}`);
      return;
    }
    // 与 buildPatch 保持一致：参数与工作目录只对 app 生效，
    // 否则切换类型后残留的旧值会让「测试」验到不会保存的内容
    if (!checkLaunchLimits()) return;
    const res = await launchTarget({
      kind,
      target,
      args: kind === "app" ? parseArgs(argsText) : [],
      workDir: kind === "app" ? workDir.trim() || undefined : undefined,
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

  // 把焦点圈在抽屉内：aria-modal 只是语义标注，浏览器不会因此阻止 Tab
  // 跑到背后的工具栏与搜索框。抽屉常驻打开，active 恒为 true。
  const trapRef = useFocusTrap<HTMLElement>(true);

  // Escape 关闭抽屉：必须走 requestClose 保留二次确认。
  // 多个对话框同时存在时用 escStack 仲裁，只有最上层响应 Escape，
  // 否则会连「关于」对话框一起关掉（stopPropagation 对同 target 无效）。
  useEffect(() => {
    const owner = pushEscOwner();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 中文输入法组合期间的 Escape 用于取消候选词，不应关闭抽屉
      if (e.isComposing) return;
      if (isConfirmOpen()) return;
      if (!isTopEscOwner(owner)) return;
      void requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      removeEscOwner(owner);
    };
  }, [requestClose]);

  return (
    <>
      <div className="drawer-backdrop" onClick={() => void requestClose()} />
      <aside
        ref={trapRef}
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="button-editor-title"
      >
        <div className="drawer-header">
          <span className="drawer-title" id="button-editor-title">
            {mode === "create" ? "新增按钮" : "编辑按钮"}
          </span>
          <button
            className="drawer-close"
            onClick={() => void requestClose()}
            title="关闭"
            aria-label="关闭"
          >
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
              maxLength={MAX_BUTTON_LABEL_LEN}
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
                    onClick={() => changeKind(k)}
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
                {kind === "url"
                  ? "网页地址"
                  : kind === "dir"
                    ? "目录路径"
                    : kind === "file"
                      ? "文件路径"
                      : "程序路径"}
              </span>
              <div className="target-row">
                <input
                  className="input"
                  value={target}
                  spellCheck={false}
                  maxLength={MAX_TARGET_LEN * 2}
                  placeholder={
                    kind === "url"
                      ? "https://example.com"
                      : kind === "dir"
                        ? "%USERPROFILE%\\Documents 或 D:\\Projects"
                        : kind === "file"
                          ? "C:\\path\\to\\file.xlsx"
                          : "C:\\Program Files\\App\\app.exe"
                  }
                  onChange={(e) => touchTarget(e.target.value)}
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
                  maxLength={MAX_ARG_LEN * MAX_ARGS}
                  placeholder={'--profile 默认 或用引号包裹空格："C:\\My Docs"'}
                  onChange={(e) => touchArgs(e.target.value)}
                />
                <span className="field-hint">空格分隔；参数含空格时用双引号包裹。</span>
              </label>
              <label className="field">
                <span className="field-label">工作目录（可选）</span>
                <input
                  className="input"
                  value={workDir}
                  spellCheck={false}
                  maxLength={MAX_WORK_DIR_LEN}
                  placeholder="C:\\Projects"
                  onChange={(e) => touchWorkDir(e.target.value)}
                />
              </label>
            </>
          )}

          {isMultiMode && (
            <SuperItemsEditor
              items={items}
              onChange={editItems}
              onPickItem={(uid) => void handlePickItem(uid)}
              gapMs={launchGapMs}
              onGapChange={(n) => {
                setLaunchGapMs(n);
                setProbe(null);
              }}
            />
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
              maxLength={MAX_BUTTON_NOTE_LEN}
            />
          </label>

          <div className="field">
            <button
              className="tool-btn"
              type="button"
              onClick={handleTest}
              disabled={isMultiMode ? items.every((it) => !it.target.trim()) : !target.trim()}
            >
              <IconPlay size={12} />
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
