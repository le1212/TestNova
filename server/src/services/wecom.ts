/** 企业微信机器人应用服务：配置校验、项目范围、启停水位与测试发送；SQL 在 repositories/wecom.ts。 */
import { ApiError } from '../errors.js';
import { runWecomDispatchOnce, sendWecomMarkdown, wecomOutboxStats } from '../wecom/dispatch.js';
import * as wecom from '../repositories/wecom.js';

const WEBHOOK_PREFIX = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=';

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function asFlag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  return undefined;
}

function apiError(status: number, code: string, message?: string): never {
  throw new ApiError(status, message || code, { error: code, ...(message ? { message } : {}) });
}

function projectIdsOf(body: Record<string, unknown>): number[] {
  const raw = Array.isArray(body.project_ids)
    ? body.project_ids.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
    : Number(body.project_id) > 0 ? [Number(body.project_id)] : [];
  return [...new Set(raw)];
}

async function assertProjectsExist(ids: number[]): Promise<void> {
  if (!ids.length) return;
  const found = await wecom.findProjectsByIds(ids);
  if (found.length !== ids.length) apiError(404, 'project_not_found');
}

function isUniqueError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE');
}

export async function listRobots(): Promise<{ items: wecom.WecomRobotRow[]; outbox: unknown }> {
  return { items: await wecom.listRobots(), outbox: await wecomOutboxStats() };
}

export async function createRobot(body: Record<string, unknown>): Promise<{ ok: true; id: number; scope: string; projects: number[] }> {
  const name = text(body.name, 64);
  const webhookUrl = text(body.webhook_url, 300);
  if (!webhookUrl.startsWith(WEBHOOK_PREFIX)) {
    apiError(400, 'invalid_webhook', 'webhook 地址不合法：请在企业微信群「添加机器人」后复制完整地址');
  }
  const ids = projectIdsOf(body);
  const wantsAll = !ids.length;
  const scope = wantsAll ? 'all' : ids.length > 1 ? 'multi' : 'project';
  await assertProjectsExist(ids);

  let robotId: number;
  try {
    robotId = await wecom.insertRobot({
      name,
      webhookUrl,
      scope,
      projectId: wantsAll ? null : ids[0],
    });
  } catch (error) {
    if (isUniqueError(error)) {
      apiError(409, 'webhook_exists', '该 webhook 地址已添加过：一个群只需挂一个机器人，改通知范围请编辑既有机器人');
    }
    throw error;
  }
  if (scope === 'multi') {
    for (const projectId of ids) await wecom.insertRobotProject(robotId, projectId);
  }
  return { ok: true, id: robotId, scope, projects: ids };
}

export async function updateRobot(id: number, body: Record<string, unknown>): Promise<{ ok: true }> {
  const current = await wecom.findRobotById(id);
  if (!current) apiError(404, 'not_found');

  const name = body.name !== undefined ? text(body.name, 64) : current.name;
  let webhookUrl = current.webhook_url;
  if (body.webhook_url !== undefined) {
    webhookUrl = text(body.webhook_url, 300);
    if (!webhookUrl.startsWith(WEBHOOK_PREFIX)) apiError(400, 'invalid_webhook', 'webhook 地址不合法');
  }
  const enabledFlag = asFlag(body.enabled);
  const enabled = enabledFlag === undefined ? current.enabled : enabledFlag ? 1 : 0;

  let projectId = current.project_id;
  if (body.project_ids !== undefined || body.project_id !== undefined) {
    const ids = projectIdsOf(body);
    await assertProjectsExist(ids);
    projectId = ids[0] ?? null;
    const scope = ids.length > 1 ? 'multi' : ids.length === 1 ? 'project' : 'all';
    await wecom.deleteRobotProjects(id);
    if (scope === 'multi') {
      for (const pid of ids) await wecom.insertRobotProject(id, pid);
    }
    await wecom.updateRobotScope(id, scope);
  }

  const reopened = enabled === 1 && current.enabled === 0 ? 1 : 0;
  try {
    await wecom.updateRobot({ id, name, webhookUrl, enabled, projectId, reopened });
  } catch (error) {
    if (isUniqueError(error)) apiError(409, 'webhook_exists', '该 webhook 地址已被其他机器人使用');
    throw error;
  }
  return { ok: true };
}

export async function deleteRobot(id: number): Promise<{ ok: true }> {
  const changes = await wecom.deleteRobot(id);
  if (!changes) apiError(404, 'not_found');
  return { ok: true };
}

export async function testSend(body: Record<string, unknown>): Promise<{ ok: true }> {
  const robotId = Number(body.robot_id) > 0 ? Number(body.robot_id) : 0;
  const robot = await wecom.findRobotForTest(robotId);
  if (!robot) apiError(404, 'not_found', '机器人不存在');
  const result = await sendWecomMarkdown(
    robot.webhook_url,
    `**测试管理系统**\n企业微信机器人「${robot.name || robot.id}」连通性测试。`,
  );
  if (!result.ok) apiError(502, 'send_failed', result.error);
  return { ok: true };
}

export async function dispatchNow(): Promise<{ ok: true; sent: number; failed: number }> {
  return { ok: true, ...await runWecomDispatchOnce() };
}
