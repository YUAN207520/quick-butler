import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

// Tauri 会在开发时把 devUrl 指向 5183，构建产物输出到 dist
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  define: {
    // 版本号单一来源：package.json。由 Vite 注入前端，供「关于」对话框与更新比对使用
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    // 绑定 IPv4：WebView2 访问 localhost 时可能解析到 127.0.0.1
    host: "127.0.0.1",
    port: 5183,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/.cargo/**"] },
  },
  build: {
    target: "chrome120",
    minify: "esbuild",
    sourcemap: false,
  },
});
