/**
 * 执行附件文件生命周期：引用计数判定与物理删除。
 *
 * 从 routes/attachments.ts 下沉到 service（AGENTS §2.3 分层）：
 * 需求批注解绑等非 HTTP 场景也要复用，且模块 index 不应再导出 routes 内部实现。
 */
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ATTACH_DIR } from '../../../db.js';
import { countAttachmentReferences } from './access.js';

/** 图片缩略图（webp 320px 以内等比）落盘目录，与附件目录同级；动图/矢量/生成失败一律回退原图。 */
export const THUMB_DIR = join(ATTACH_DIR, '..', 'attachments-thumbs');

/** 附件文件是否仍被缺陷附件、未删除的执行附件或批注图片引用；引用计数归零才允许物理删除。 */
export async function attachmentFileReferenced(storageKey: string): Promise<boolean> {
  if (!storageKey) return true;
  return (await countAttachmentReferences(storageKey)) > 0;
}

/** 物理删除附件文件；路径分量黑名单校验防穿越，与其他附件路由保持一致。 */
export function unlinkAttachmentFile(storageKey: string): void {
  if (!storageKey || storageKey === '.' || storageKey === '..' || /[\\/:*?"<>|\0-\x1f\x7f]/.test(storageKey)) return;
  const file = join(ATTACH_DIR, storageKey);
  if (existsSync(file)) {
    try { unlinkSync(file); } catch { /* 已被并发删除 */ }
  }
  try { unlinkSync(join(THUMB_DIR, `${storageKey}.webp`)); } catch { /* 无缩略图 */ }
}
