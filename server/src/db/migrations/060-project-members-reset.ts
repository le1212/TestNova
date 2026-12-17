import type { Migration } from './types.js';

/**
 * 项目成员收紧（deny-by-default）配套清洗：此前 seed 会把「所有用户 × 所有项目」
 * 全量写入 project_members，导致项目可见性过滤形同虚设。历史行无法区分显式授权与
 * 全量发放，统一清空后重建：
 * - 系统管理员不受成员关系限制，仍可见/可管理全部项目；
 * - 项目创建流程已自动把创建者写为 project_manager；
 * - 其余成员由管理员在「设置 → 项目成员」中补录。
 */
export const projectMembersReset: Migration = {
  version: 60,
  name: 'project-members-reset',
  up(db) {
    db.prepare(`DELETE FROM project_members`).run();
  },
};
