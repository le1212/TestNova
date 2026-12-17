/** 需求原文批注路由：划重点（高亮）与选中评论，含锚点漂移兜底所需的前后文字段。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import multer from '@koa/multer';
import { requireRole } from '../../../auth.js';
import { attachmentStorage, decodeUploadName } from '../../../http/attachmentUpload.js';
import { attachmentFileReferenced, unlinkAttachmentFile } from '../../execution/index.js';
import {
  createAnnotationComment,
  createRequirementAnnotation,
  deleteRequirementAnnotation,
  listAnnotationDiscussion,
  listRequirementAnnotationsForUser,
  registerAnnotationAttachment,
  removeAnnotationAttachment,
  updateRequirementAnnotation,
} from '../services/annotations.js';
import { reply } from '../../../http/reply.js';
import { route } from '../../../http/route.js';
import { ApiError } from '../../../errors.js';
import { guardUpload } from '../../../http/upload.js';

/** 批注图片上限：截图/照片足够，远小于证据录屏的 200MB，避免误传大文件拖慢留言。 */
const ANNOTATION_IMAGE_MAX_MB = 20;
const ANNOTATION_IMAGE_MIME = /^image\/(png|jpe?g|webp|gif|bmp)$/i;

const annotationImageUpload = multer({
  storage: attachmentStorage,
  limits: { fileSize: ANNOTATION_IMAGE_MAX_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ANNOTATION_IMAGE_MIME.test(String(file.mimetype || ''))) {
      cb(new ApiError(400, `仅支持 PNG / JPG / WEBP / GIF / BMP 图片（收到 ${file.mimetype || '未知类型'}）`), false);
      return;
    }
    cb(null, true);
  },
});

/** 上传拒收错误：超限转成明确的 400 文案，其余异常交给全局处理器。 */
const annotationImageUploadGuard = guardUpload(annotationImageUpload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `超过 ${ANNOTATION_IMAGE_MAX_MB}MB 限制` : error.message;
  return new ApiError(400, `图片上传失败：${detail}`);
});

/** 引用计数归零才物理删除文件（文件可能与缺陷/执行附件同目录共存，不能只看本表）。 */
async function unlinkIfUnreferenced(storageKey: string): Promise<void> {
  if (!(await attachmentFileReferenced(storageKey))) unlinkAttachmentFile(storageKey);
}

export function registerRequirementAnnotationRoutes(router: Router): void {
  /** 批注/留言图片：先上传成孤儿记录，保存批注或留言时回填归属；文件进 ATTACH_DIR，读取复用 /execution/attachments/:name?token=。 */
  router.post('/annotation-attachments', requireRole(['admin', 'member']), annotationImageUploadGuard, route('requirements', async (ctx: AppContext) => {
    if (!ctx.request.file) {
      reply(ctx, 400, { error: '缺少图片文件' });
      return;
    }
    const { body, orphanKeys } = await registerAnnotationAttachment(
      ctx.request.file,
      ctx.state.user,
      decodeUploadName(ctx.request.file.originalname || 'image'),
    );
    for (const key of orphanKeys) await unlinkIfUnreferenced(key);
    ctx.body = body;
  }));

  /** 删除暂存中的图片：仅上传者或管理员，已随批注/留言保存的走删除批注清理。 */
  router.delete('/annotation-attachments/:id', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const removed = await removeAnnotationAttachment(Number(ctx.params.id), ctx.state.user);
    if (!removed) {
      ctx.body = { ok: true };
      return;
    }
    await unlinkIfUnreferenced(removed.storageKey);
    ctx.body = { ok: true };
  }));

  router.get('/:id/annotations', route('requirements', async (ctx: AppContext) => {
    ctx.body = await listRequirementAnnotationsForUser(ctx.state.user!.id, Number(ctx.params.id));
  }));

  router.post('/:id/annotations', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await createRequirementAnnotation(Number(ctx.params.id), ctx.request.body, ctx.state.user);
  }));

  router.put('/annotations/:annotationId', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    await updateRequirementAnnotation(Number(ctx.params.annotationId), ctx.request.body, ctx.state.user);
    ctx.body = { ok: true };
  }));

  router.delete('/annotations/:annotationId', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const keys = await deleteRequirementAnnotation(Number(ctx.params.annotationId), ctx.state.user);
    // 级联会先删掉批注、留言与附件记录，文件是否可物理删除要在删除前收集
    for (const key of keys) await unlinkIfUnreferenced(key);
    ctx.body = { ok: true };
  }));

  router.get('/annotations/:annotationId/comments', route('requirements', async (ctx: AppContext) => {
    ctx.body = await listAnnotationDiscussion(ctx.state.user!.id, Number(ctx.params.annotationId));
  }));

  router.post('/annotations/:annotationId/comments', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await createAnnotationComment(Number(ctx.params.annotationId), ctx.request.body, ctx.state.user);
  }));
}
