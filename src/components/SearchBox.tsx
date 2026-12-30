import { IconSearch, IconClose } from "./Icons";
import { useSearchStore } from "../store/configStore";

export function SearchBox() {
  const query = useSearchStore((s) => s.query);
  const setQuery = useSearchStore((s) => s.setQuery);
  return (
    <div className="search-box">
      <IconSearch />
      <input
        value={query}
        placeholder="搜索按钮名称、目标路径…"
        aria-label="搜索按钮名称、目标路径"
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") setQuery("");
        }}
      />
      {query && (
        <button
          className="search-clear"
          onClick={() => setQuery("")}
          title="清除"
          aria-label="清除搜索内容"
        >
          <IconClose size={10} />
        </button>
      )}
    </div>
  );
}
