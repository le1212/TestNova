/**
 * Skills 域 HTTP 适配：只做参数读取、路由级角色门禁、上传中间件与响应赋值。
 * 业务规则、事务与数据访问分别在 services/skills.ts、repositories/skills.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import multer from '@koa/multer';
import { authRequired, requireRole } from '../../auth.js';
import { route } from '../../http/route.js';
import { ApiError } from '../../errors.js';
import { guardUpload } from '../../http/upload.js';
import * as skills from './services/skills.js';

export const skillsRouter = new Router({ prefix: '/api/skills' });
skillsRouter.use(authRequired);

/** 技能包上传上限。 */
const SKILL_UPLOAD_MAX_MB = 20;
const SKILL_UPLOAD_MAX_FILES = 500;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: SKILL_UPLOAD_MAX_MB * 1024 * 1024, files: SKILL_UPLOAD_MAX_FILES } });

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

skillsRouter.get('/', route('skills', async (ctx: AppContext) => {
  ctx.body = await skills.listSkills(ctx.query.project_id);
}));

skillsRouter.post('/', requireRole(['admin', 'member']), route('skills', async (ctx: AppContext) => {
  ctx.body = await skills.createSkill(bodyOf(ctx));
}));

skillsRouter.put('/:id', requireRole(['admin', 'member']), route('skills', async (ctx: AppContext) => {
  ctx.body = await skills.updateSkill(ctx.params.id, bodyOf(ctx));
}));

skillsRouter.delete('/:id', requireRole(['admin', 'member']), route('skills', async (ctx: AppContext) => {
  ctx.body = await skills.deleteSkill(ctx.params.id);
}));

const packageUpload = guardUpload(upload.fields([{ name: 'files', maxCount: SKILL_UPLOAD_MAX_FILES }, { name: 'file', maxCount: 1 }]), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE'
    ? `文件超过 ${SKILL_UPLOAD_MAX_MB}MB 限制`
    : error.code === 'LIMIT_FILE_COUNT' ? `单次最多上传 ${SKILL_UPLOAD_MAX_FILES} 个文件` : error.message;
  return new ApiError(400, `上传失败：${detail}`);
});

skillsRouter.post('/import', requireRole(['admin', 'member']), packageUpload, route('skills', async (ctx: AppContext) => {
  const uploaded = (ctx.request.files as { [_fieldname: string]: multer.File[] } | undefined) || {};
  const files = [...(uploaded.files || []), ...(uploaded.file || [])];
  ctx.body = await skills.importSkill(files, bodyOf(ctx));
}));

skillsRouter.get('/:id/files', route('skills', async (ctx: AppContext) => {
  ctx.body = await skills.listSkillFiles(ctx.params.id);
}));

skillsRouter.get('/:id/files/*path', route('skills', async (ctx: AppContext) => {
  ctx.body = await skills.getSkillFile(ctx.params.id, ctx.params.path);
}));
