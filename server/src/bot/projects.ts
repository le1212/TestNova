import {
  findBotProjectsByName,
  searchBotProjectsByName,
} from '../repositories/bot.js';
import { findProjectById } from '../modules/projects/index.js';

export type ProjectResolution =
  | { ok: true; scope: 'all' | 'project'; id: number | null; name: string }
  | { ok: false; message: string };

/** 绑定命令的项目解析（微信/飞书共用）：支持「所有项目/全部项目」、项目 ID 与项目名精确匹配，同名给出候选。 */
export async function resolveProjectArg(arg: string): Promise<ProjectResolution> {
  const keyword = arg.trim();
  if (!keyword) return { ok: false, message: '用法：绑定 <项目ID 或 项目名>，或「绑定 所有项目」' };
  if (/^(所有项目|全部项目|all|所有|全部)$/i.test(keyword)) {
    return { ok: true, scope: 'all', id: null, name: '全部项目' };
  }
  if (/^\d+$/.test(keyword)) {
    const row = await findProjectById(Number(keyword));
    return row ? { ok: true, scope: 'project', id: row.id, name: row.name } : { ok: false, message: `没有找到 ID 为 ${keyword} 的项目。` };
  }
  const rows = await findBotProjectsByName(keyword);
  if (rows.length === 1) return { ok: true, scope: 'project', id: rows[0].id, name: rows[0].name };
  if (rows.length > 1) return { ok: false, message: `有 ${rows.length} 个同名项目，请改用「绑定 <项目ID>」。` };
  const fuzzy = await searchBotProjectsByName(keyword, 5);
  if (!fuzzy.length) return { ok: false, message: '没有找到匹配的项目，可用「绑定 所有项目」或「绑定 <项目ID>」。' };
  return { ok: false, message: `没找到完全匹配的项目。相近的有：${fuzzy.map((item) => `${item.name}(${item.id})`).join('、')}` };
}
