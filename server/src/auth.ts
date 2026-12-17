/** 登录接口，以及身份认证和角色权限中间件。 */
import Router from '@koa/router';
import type { Next } from 'koa';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { DATABASE_DRIVER, asyncDb } from './db.js';
import { canAccessProjectAsync, isSystemAdminAsync, seedRbac } from './rbac.js';
import { logAudit } from './modules/platform/public.js';
import type { AppContext } from './http/context.js';
import { reply } from './http/reply.js';

const JWT_SECRET = process.env.JWT_SECRET || 'tcm-local-secret';
if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || JWT_SECRET === 'tcm-local-secret')) {
  throw new Error('JWT_SECRET must be set to a non-default value in production');
}
const TOKEN_TTL = '7d';

export interface AuthedUser {
  id: number;
  username: string;
  display_name: string;
  role: string;
  session_version?: number;
  is_system_admin?: boolean;
}

/** 平台系统管理员判定唯一入口：is_system_admin 由 isSystemAdminAsync 计算，业务侧禁止散写 === true。 */
export function isSystemAdminUser(user: Pick<AuthedUser, 'is_system_admin'> | null | undefined): boolean {
  return user?.is_system_admin === true;
}

export function signToken(user: AuthedUser, extraClaims?: Record<string, unknown>): string {
  return jwt.sign({ ...user, ...(extraClaims || {}) }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

/** 仅验证签名并解出 claims（不查库）：供 MCP 入口识别 OAuth 令牌的 jti 做撤销校验。 */
export function verifyTokenClaims(token: string): (AuthedUser & Record<string, unknown>) | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AuthedUser & Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function authRequired(ctx: AppContext, next: Next): Promise<void> {
  const header = ctx.get('authorization');
  // <img>/<video> 等资源标签无法携带 Authorization 头，允许 ?token= 查询参数认证。
  const queryToken = typeof ctx.query.token === 'string' && ctx.query.token ? ctx.query.token : null;
  const token = header.startsWith('Bearer ') ? header.slice(7) : queryToken;
  if (!token) {
    reply(ctx, 401, { error: '未登录或登录已过期' });
    return;
  }
  let payload: AuthedUser;
  try {
    payload = jwt.verify(token, JWT_SECRET) as AuthedUser;
  } catch {
    reply(ctx, 401, { error: '未登录或登录已过期' });
    return;
  }

  const current = await asyncDb.get<any>(`SELECT id, username, display_name, role, status, session_version FROM users WHERE id = ?`, [payload.id]);
  if (!current || current.status === 'disabled') {
    reply(ctx, 401, { error: 'account_disabled', message: '账户已禁用' });
    return;
  }
  if (payload.session_version && Number(payload.session_version) !== Number(current.session_version || 1)) {
    reply(ctx, 401, { error: 'session_expired', message: '会话已失效，请重新登录' });
    return;
  }
  const body = ctx.request.body || {};
  ctx.state.user = { id: current.id, username: current.username, display_name: current.display_name, role: current.role, session_version: current.session_version, is_system_admin: await isSystemAdminAsync(current.id) };
  // 项目访问守卫：请求显式携带项目或需求标识时（query/body），非成员与资源不存在同形返回 404，不泄露存在性。
  // 以资源自身 id 寻址的路由（/cases/:id 等）由各资源路由的中间件与加载器逐一校验。
  let guardTarget = Number(ctx.query.project_id ?? ctx.query.projectId ?? body.project_id ?? body.projectId ?? 0) || 0;
  if (!guardTarget) {
    const requirementId = Number(ctx.query.requirement_id ?? body.requirement_id ?? 0);
    if (requirementId > 0) {
      const doc = await asyncDb.get<{ project_id: number }>(`SELECT project_id FROM requirements WHERE id = ?`, [requirementId]);
      guardTarget = doc ? Number(doc.project_id) : -1;
    }
  }
  if (guardTarget && !(await canAccessProjectAsync(current.id, guardTarget))) {
    reply(ctx, 404, { error: 'project_not_found', message: '项目不存在或无权访问' });
    return;
  }
  await next();
}

export function requireRole(roles: string[]) {
  return async (ctx: AppContext, next: Next): Promise<void> => {
    const user = ctx.state.user;
    const hasLegacyRole = Boolean(user && roles.includes(user.role));
    const hasSystemRole = Boolean(user && roles.includes('admin') && (await isSystemAdminAsync(user.id)));
    const current = user ? await asyncDb.get<{ status: string }>(`SELECT status FROM users WHERE id = ?`, [user.id]) : null;
    if (!user || (!hasLegacyRole && !hasSystemRole) || current?.status === 'disabled') {
      reply(ctx, 403, { error: '无权限执行此操作' });
      return;
    }
    await next();
  };
}

export const authRouter = new Router({ prefix: '/api/auth' });

authRouter.post('/login', async (ctx: AppContext) => {
  const { username, password } = ctx.request.body || {};
  if (!username || !password) {
    reply(ctx, 400, { error: '请输入用户名和密码' });
    return;
  }
  const user = await asyncDb.get<any>(`SELECT * FROM users WHERE username = ?`, [username]);
  if (!user || user.status === 'disabled') {
    reply(ctx, 401, { error: user ? 'account_disabled' : '用户名或密码错误', message: user ? '账户已禁用' : undefined });
    return;
  }
  if (!bcrypt.compareSync(password, user.password_hash)) {
    reply(ctx, 401, { error: '用户名或密码错误' });
    return;
  }
  // RBAC 种子只服务 SQLite 新库；MySQL 目标库的角色/权限由数据迁移带入。
  if (DATABASE_DRIVER === 'sqlite') seedRbac();
  await asyncDb.run(`UPDATE users SET last_login_at = datetime('now','localtime') WHERE id = ?`, [user.id]);
  const payload: AuthedUser = {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    role: user.role,
    session_version: Number(user.session_version || 1),
    is_system_admin: await isSystemAdminAsync(user.id),
  };
  logAudit(user.username, 'login', undefined, '用户登录');
  ctx.body = { token: signToken(payload), user: payload };
});

authRouter.get('/me', authRequired, (ctx: AppContext) => {
  ctx.body = { user: ctx.state.user };
});
