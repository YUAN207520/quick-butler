/// <reference types="vite/client" />

/** 构建时由 vite.config.ts 注入，值取自 package.json 的 version */
declare const __APP_VERSION__: string;

declare module "*.svg" {
  const src: string;
  export default src;
}
