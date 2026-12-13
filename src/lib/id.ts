/**
 * 统一 id 生成器：时间戳 + 递增序号 + 随机后缀。
 * 同一毫秒内多次生成也不会碰撞；序号保证进程内严格单调，
 * 随机后缀覆盖多实例/导入等无法共享序号的场景。
 */
let seq = 0;

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${(seq++).toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}
