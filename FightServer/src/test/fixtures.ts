import { readFileSync } from 'node:fs';
import type { LoopMode } from '../../../FightShared/src/protocol.ts';

// 按模式查找当前共享资源的ID，避免测试依赖某次导表时的固定编号。
export function globalIdFor(mode: LoopMode): number {
  const rows = JSON.parse(readFileSync(new URL('../../resource/assets/json/fight_global_xls.json', import.meta.url), 'utf8')) as Record<number, { id: number; loopType: LoopMode }>;
  const row = Object.values(rows).find(value => value.loopType === mode);
  if (!row) throw new Error(`测试资源中缺少${mode}模式`);
  return row.id;
}
