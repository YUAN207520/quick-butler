import { useCallback, useEffect, useRef, useState } from "react";
import type { ShortcutButton } from "./types/config";
import { AppShell, type NewButtonTarget } from "./components/AppShell";
import { ToastStack, useToasts } from "./components/Toasts";
import { ConfirmDialog, confirmDialog } from "./components/ConfirmDialog";
import { ContextMenuHost } from "./components/ContextMenu";
import { useConfigStore, useEditStore } from "./store/configStore";
import { launchMultiTargets, launchTarget, logFrontendError, showMainWindow } from "./lib/ipc";
import { exportConfigTo, importConfigFrom } from "./lib/persist";
import { ensureCloseGuard } from "./lib/closeGuard";

export default function App() {
  const init = useConfigStore((s) => s.init);
  const setConfig = useConfigStore((s) => s.setConfig);
  const removeButton = useConfigStore((s) => s.removeButton);
  // 解构出稳定的回调引用；toasts 对象每次 toast 增删都会换新，直接依赖会让下游 memo 失效
  const { notify, success, error, info, items: toastItems } = useToasts();
  const [newButtonGroup, setNewButtonGroup] = useState<NewButtonTarget | null>(null);
  // 正在启动中的按钮 id：提交后到返回前忽略重复点击（用 ref 避免触发重渲染）
  const launchingRef = useRef<Set<string>>(new Set());

  // 启动失败时引导用户去修按钮：非编辑模式下没有任何入口能直接改配置，
  // 只能手动进编辑模式再找到它。这里把「进入编辑模式 + 打开该按钮」合成一步。
  // 不自动弹出：失败可能只是网络盘未挂载等临时原因，此时弹编辑器会打扰用户。
  const gotoEdit = useCallback((groupId: string, buttonId: string) => {
    useEditStore.getState().setEditing(true);
    useEditStore.getState().openButtonEditor(groupId, buttonId);
  }, []);

  useEffect(() => {
    void init();
  }, [init]);

  // 关闭守卫（Alt+F4 / 任务栏关闭 / 标题栏按钮都统一走 flush → 确认 → destroy）
  useEffect(() => {
    void ensureCloseGuard();
  }, []);

  // 前端未捕获异常转发到后端日志文件：release 无控制台，console.error
  // 用户看不到，落盘日志是崩溃诊断的唯一可靠通道
  useEffect(() => {
    const onError = (e: ErrorEvent) => {
      logFrontendError(`${e.message} @ ${e.filename ?? "?"}:${e.lineno ?? 0}:${e.colno ?? 0}`);
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const reason = e.reason;
      const text =
        reason instanceof Error
          ? `${reason.name}: ${reason.message}\n${reason.stack ?? ""}`
          : String(reason);
      logFrontendError(`unhandledrejection: ${text}`);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  // 首帧渲染后显示主窗口，避免看到空白或按钮突变的中间态；2 秒兜底强制显示
  useEffect(() => {
    // 兜底定时器必须在 rAF 路径成功后立即清掉：否则正常启动时
    // 2 秒后还会再调一次 showMainWindow（重复 unminimize/show/focus）
    const fallback = setTimeout(() => void showMainWindow(), 2000);
    // 两层 rAF 都要能被取消：StrictMode 下 effect 会立刻跑一次 cleanup，
    // 若外层已执行，只取消外层 id 拦不住内层的这次调用
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        clearTimeout(fallback);
        void showMainWindow();
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      if (inner) cancelAnimationFrame(inner);
      clearTimeout(fallback);
    };
  }, []);

  // 全局屏蔽 WebView2 默认右键菜单（刷新/另存为等）；输入框保留原生编辑菜单
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable='true']")) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  const handleLaunch = useCallback(
    async (groupId: string, button: ShortcutButton) => {
      // 启动网络盘上的程序可能耗时数秒，期间用户容易以为没反应而重复点击；
      // 同一按钮在飞行中直接忽略后续点击，避免重复启动（对 .bat 之类有副作用的程序尤其重要）
      if (launchingRef.current.has(button.id)) return;
      launchingRef.current.add(button.id);
      // 失败提示统一带「去编辑」入口：非编辑模式下用户没有别的方式直接修这个按钮
      const failWithEdit = (msg: string) =>
        error(msg, { label: "去编辑", onClick: () => gotoEdit(groupId, button.id) });
      try {
        // 超级按钮：逐个打开成员目标，任一失败都汇报，不因一个失败中断其余
        if (button.kind === "multi") {
          const valid = button.items.filter((it) => it.target.trim());
          if (valid.length === 0) {
            failWithEdit(`「${button.label}」还没有配置任何目标，请进入编辑模式添加`);
            return;
          }
          const results = await launchMultiTargets(valid, button.launchGapMs ?? 0);
          const failed = results.filter((r) => !r.ok);
          // failed 非空时才取首条消息，避免索引可能为空
          const firstError = failed[0]?.message ?? "未知错误";
          if (failed.length === 0) {
            success(`「${button.label}」已打开 ${valid.length} 个目标`);
          } else if (failed.length === valid.length) {
            failWithEdit(`「${button.label}」全部打开失败：${firstError}`);
          } else {
            failWithEdit(
              `「${button.label}」${valid.length - failed.length} 个成功，${failed.length} 个失败：${firstError}`,
            );
          }
          return;
        }
        if (!button.target.trim()) {
          failWithEdit(`「${button.label}」还没有配置目标，请进入编辑模式设置`);
          return;
        }
        const res = await launchTarget({
          kind: button.kind,
          target: button.target,
          args: button.args,
          workDir: button.workDir,
        });
        if (res.ok) success(res.message);
        else failWithEdit(res.message);
      } finally {
        launchingRef.current.delete(button.id);
      }
    },
    [success, error, gotoEdit],
  );

  const handleDelete = useCallback(
    async (groupId: string, button: ShortcutButton) => {
      const ok = await confirmDialog(
        `确定删除按钮「${button.label}」？`,
        "删除后该位置会保留为空白按钮，可随时重新填入。",
      );
      if (!ok) return;
      removeButton(groupId, button.id);
      info(`已删除「${button.label}」，原位置已留空`);
    },
    [removeButton, info],
  );

  const handleExport = useCallback(async () => {
    try {
      const path = await exportConfigTo(useConfigStore.getState().config);
      if (path) success(`已导出到 ${path}`);
    } catch (e) {
      error(`导出失败：${String(e)}`);
    }
  }, [success, error]);

  const handleImport = useCallback(async () => {
    try {
      // 先选文件并解析校验：文件格式不对时在校验阶段就会抛错，
      // 此时尚未覆盖任何配置，不必打扰用户确认。
      const imported = await importConfigFrom();
      if (!imported) return;

      // 导入会整体替换当前配置且无法撤销，必须二次确认。
      // 删除单个按钮都要确认，覆盖全部按钮更不能静默执行。
      const ok = await confirmDialog(
        "确定导入并覆盖当前配置？",
        "当前所有分组与按钮会被导入文件中的配置替换，此操作无法撤销。如担心丢失，建议先导出一份备份。",
      );
      if (!ok) return;

      setConfig(imported);
      success("配置导入成功");
    } catch (e) {
      error(String(e instanceof Error ? e.message : e));
    }
  }, [setConfig, success, error]);

  // 本版本不提供全局快捷键：切换编辑模式只能通过工具栏按钮。
  // 抽屉的 Escape 关闭由 ButtonEditor 自行处理（需走未保存二次确认），此处不拦截。

  return (
    <>
      <AppShell
        onLaunch={handleLaunch}
        onDelete={handleDelete}
        onNotify={notify}
        onExport={handleExport}
        onImport={handleImport}
        newButtonGroup={newButtonGroup}
        setNewButtonGroup={setNewButtonGroup}
      />
      <ToastStack items={toastItems} />
      <ConfirmDialog />
      <ContextMenuHost />
    </>
  );
}
