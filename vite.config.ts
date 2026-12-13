import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri 会在开发时把 devUrl 指向 5183，构建产物输出到 dist
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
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
