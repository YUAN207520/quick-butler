import { memo, useEffect, useRef, useState } from "react";
import { useConfigStore } from "../store/configStore";

/** 顶部「超级快捷键合集」横幅 + 设计者署名。 */
export const Banner = memo(function Banner() {
  const designer = useConfigStore((s) => s.config.designer);
  const renameDesigner = useConfigStore((s) => s.renameDesigner);
  const [draft, setDraft] = useState(designer);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前草稿是否由本组件正在编辑；用于区分外部变更，避免打断输入 */
  const editingRef = useRef(false);

  // 只在外部变更（如导入配置）时同步草稿；本组件触发的保存不回灌
  useEffect(() => {
    if (editingRef.current) return;
    setDraft(designer);
  }, [designer]);

  // 输入即防抖保存，避免输入后直接关窗（不触发 blur）导致署名丢失
  const handleChange = (value: string) => {
    setDraft(value);
    editingRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const next = value.trim() || "Zheng Zhongping";
      if (next !== useConfigStore.getState().config.designer) {
        renameDesigner(next);
      }
      editingRef.current = false;
    }, 500);
  };

  // 卸载时清理计时器
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <div className="banner">
      <div className="banner-center">
        <h1 className="banner-title">超级快捷键合集</h1>
        <div className="banner-subtitle">QUICK BUTLER · EFFICIENCY STARTER</div>
      </div>

      <div className="banner-designer">
        <span>设计人：</span>
        <input
          className="designer-name"
          value={draft}
          spellCheck={false}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={() => {
            editingRef.current = false;
            if (timerRef.current) clearTimeout(timerRef.current);
            const next = draft.trim() || "Zheng Zhongping";
            setDraft(next);
            if (next !== designer) renameDesigner(next);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
          }}
          title="点击可修改设计人署名"
        />
      </div>
    </div>
);
});