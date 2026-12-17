import type { Migration } from './types.js';

/**
 * 默认组织命名与描述修正：
 * 迁移 118 的存量路径把工作区名「星测商城」（本项目名）直接抄给了默认组织，
 * 描述里还带「对标 MeterSphere 组织-项目分层」这类开发行话进入界面展示。
 * 组织是独立于项目的管理维度（用户可在界面自由创建/重命名），默认组织应有
 * 中性的名字与面向用户的描述。已 applied 的 118 冻结，按 120 修复迁移先例
 * 用新迁移做数据修正：仅重命名/改描述，不动 org_id 归属与成员关系。
 * 仅当组织仍为 118 写入的原始值时才更新，避免覆盖用户已手动改过的数据。
 */
export const defaultOrgNamingRepair: Migration = {
  version: 122,
  name: 'default-org-naming-repair',
  up(db) {
    db.prepare(
      `UPDATE organizations
       SET name = '默认组织', description = '承载数据迁移时的存量项目；可按部门或团队自行新建组织并移入项目', updated_at = ?
       WHERE code = 'XCSB-ORG' AND name = '星测商城'`
    ).run(new Date().toLocaleString('sv-SE').replace('T', ' '));
  },
};
