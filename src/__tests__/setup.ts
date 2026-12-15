// 全局测试环境准备。
// jest-dom 提供 toBeInTheDocument 等 DOM 断言；在 node 环境下 import 不会报错，
// 但只有 jsdom 环境的测试文件能真正用上这些断言。
import "@testing-library/jest-dom/vitest";
