import { useCallback, useEffect, useRef, useState } from "react";
import type { ShortcutButton } from "./types/config";
import { AppShell, type NewButtonTarget } from "./components/AppShell";
import { ToastStack, useToasts } from "./components/Toasts";
import { ConfirmDialog, confirmDialog } from "./components/ConfirmDialog";
import { ContextMenuHost } from "./components/ContextMenu";
import { useConfigStore } from "./store/configStore";
import { launchTarget, showMainWindow } from "./lib/ipc";
import { exportConfigTo, importConfigFrom } from "./lib/persist";

export default function App() {
  const init = useConfigStore((s) => s.init);
  const setConfig = useConfigStore((s) => s.setConfig);
  const removeButton = useConfigStore((s) => s.removeButton);
  // 解构出稳定的回调引用；toasts 对象每次 toast 增删都会换新，直接依赖会让下游 memo 失效
  const { notify, success, error, info, items: toastItems } = useToasts();
  const [newButtonGroup, setNewButtonGroup] = useState<NewButtonTarget | null>(null);
  // 正在启动中的按钮 id：提交后到返回前忽略重复点击（用 ref 避免触发重渲染）
  const launchingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void init();
  }, [init]);

  // 首帧渲染后显示主窗口，避免看到空白或按钮突变的中间态；2 秒兜底强制显示
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      requestAnimationFrame(() => void showMainWindow());
    });
    const fallback = setTimeout(() => void showMainWindow(), 2000);
    return () => {
      cancelAnimationFrame(raf);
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
    async (_groupId: string, button: ShortcutButton) => {
      // 启动网络盘上的程序可能耗时数秒，期间用户容易以为没反应而重复点击；
      // 同一按钮在飞行中直接忽略后续点击，避免重复启动（对 .bat 之类有副作用的程序尤其重要）
      if (launchingRef.current.has(button.id)) return;
      launchingRef.current.add(button.id);
      try {
        // 超级按钮：逐个打开成员目标，任一失败都汇报，不因一个失败中断其余
        if (button.kind === "multi") {
          const valid = button.items.filter((it) => it.target.trim());
          if (valid.length === 0) {
            error(`「${button.label}」还没有配置任何目标，请进入编辑模式添加`);
            return;
          }
          const results = await Promise.all(
            valid.map((it) =>
              launchTarget({
                kind: it.kind,
                target: it.target,
                args: it.args,
                workDir: it.workDir,
              }),
            ),
          );
          const failed = results.filter((r) => !r.ok);
          // failed 非空时才取首条消息，避免索引可能为空
          const firstError = failed[0]?.message ?? "未知错误";
          if (failed.length === 0) {
            success(`「${button.label}」已打开 ${valid.length} 个目标`);
          } else if (failed.length === valid.length) {
            error(`「${button.label}」全部打开失败：${firstError}`);
          } else {
            error(
              `「${button.label}」${valid.length - failed.length} 个成功，${failed.length} 个失败：${firstError}`,
            );
          }
          return;
        }
        if (!button.target.trim()) {
          error(`「${button.label}」还没有配置目标，请进入编辑模式设置`);
          return;
        }
        const res = await launchTarget({
          kind: button.kind,
          target: button.target,
          args: button.args,
          workDir: button.workDir,
        });
        (res.ok ? success : error)(res.message);
      } finally {
        launchingRef.current.delete(button.id);
      }
    },
    [success, error],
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
      const imported = await importConfigFrom();
      if (!imported) return;
      setConfig(imported);
      success("配置导入成功");
    } catch (e) {
      error(String(e instanceof Error ? e.message : e));
    }
  }, [setConfig, success, error]);

  // 全局快捷键：Ctrl+E 切换编辑模式由标题栏按钮承担。
  // 抽屉的 Escape 关闭由 ButtonEditor 自行处理（需走未保存二次确认），此处不再拦截。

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
