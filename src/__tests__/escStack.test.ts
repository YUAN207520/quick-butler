import { describe, expect, it } from "vitest";
import { isTopEscOwner, pushEscOwner, removeEscOwner } from "../lib/escStack";

describe("Escape 归属仲裁", () => {
  it("空栈时没有最上层", () => {
    expect(isTopEscOwner(Symbol("none"))).toBe(false);
  });

  it("后注册的对话框成为最上层", () => {
    const a = pushEscOwner();
    const b = pushEscOwner();
    try {
      expect(isTopEscOwner(b)).toBe(true);
      expect(isTopEscOwner(a)).toBe(false);
    } finally {
      removeEscOwner(b);
      removeEscOwner(a);
    }
  });

  it("上层注销后，下层重新成为最上层", () => {
    const a = pushEscOwner();
    const b = pushEscOwner();
    removeEscOwner(b);
    try {
      expect(isTopEscOwner(a)).toBe(true);
    } finally {
      removeEscOwner(a);
    }
  });

  it("重复注销同一标识不会影响其他对话框", () => {
    const a = pushEscOwner();
    const b = pushEscOwner();
    removeEscOwner(b);
    removeEscOwner(b);
    try {
      expect(isTopEscOwner(a)).toBe(true);
    } finally {
      removeEscOwner(a);
    }
  });

  it("注销不存在的标识是安全的", () => {
    const a = pushEscOwner();
    removeEscOwner(Symbol("never-pushed"));
    try {
      expect(isTopEscOwner(a)).toBe(true);
    } finally {
      removeEscOwner(a);
    }
  });
});
