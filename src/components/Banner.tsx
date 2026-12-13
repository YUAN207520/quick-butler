import { memo, useEffect, useRef, useState } from "react";
import { useConfigStore } from "../store/configStore";
import { DEFAULT_DESIGNER, MAX_DESIGNER_LEN } from "../types/config";

/** 顶部「超级快捷键合集」横幅 + 设计者署名。 */
export const Banner = memo(function Banner() {
  const designer = useConfigStore((s) => s.config.designer);
  const renameDesigner = useConfigStore((s) => s.renameDesigner);
  const [draft, setDraft] = useState(designer);
  /** 输入框是否处于聚焦编辑中；用于区分外部变更，避免打断输入 */
  const editingRef = useRef(false);

  // 只在外部变更（如导入配置）时同步草稿；本组件触发的保存不回灌
  useEffect(() => {
    if (editingRef.current) return;
    setDraft(designer);
  }, [designer]);

  // 输入即写入 store：写盘节流交给 store 的保存防抖，
  // 这样即使输入后立刻关窗（不触发 blur / 防抖未到期）签名也不会丢。
  const handleChange = (value: string) => {
    setDraft(value);
    const next = value.trim();
    // 仅在内容真的变化时写 store，避免纯空格输入触发无谓写盘
    if (next && next !== useConfigStore.getState().config.designer) {
      renameDesigner(value);
    }
  };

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
          // 与 store 的截断上限共用同一常量，避免界面输入与保存内容不符
          maxLength={MAX_DESIGNER_LEN}
          onFocus={() => {
            editingRef.current = true;
          }}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={() => {
            editingRef.current = false;
            // 清空时回退默认署名，避免界面上出现空署名
            const next = draft.trim() || DEFAULT_DESIGNER;
            setDraft(next);
            if (next !== designer) renameDesigner(next);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
          }}
          title="点击可修改设计人署名"
          aria-label="设计人署名"
        />
      </div>
    </div>
  );
});
