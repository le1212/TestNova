import type { Migration } from './types.js';

/**
 * 迁移 075：用例负责人改为用户 ID 外键
 * 
 * 目标：将 cases.author 从存储文本名称改为 author_user_id INTEGER REFERENCES users(id)，
 * 为个人工作台功能打下基础，支持可靠查询"我负责的用例"。
 * 
 * 变更：
 * 1. 新增 cases.author_user_id 列（外键指向 users.id）
 * 2. 按 display_name 精确匹配迁移历史数据
 * 3. 添加索引加速按用户查询
 * 4. 保留 author 列作为显示名称备份（向后兼容）
 */
export const caseAuthorUserId: Migration = {
  version: 75,
  name: 'case-author-user-id',
  up(db) {
    // 1. 新增 author_user_id 列
    db.exec(`
      ALTER TABLE cases ADD COLUMN author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);

    // 2. 数据迁移：按 display_name 精确匹配历史数据
    // 注意：无法匹配的保持 author_user_id = NULL，仍显示 author 文本
    db.exec(`
      UPDATE cases SET author_user_id = (
        SELECT id FROM users WHERE display_name = cases.author LIMIT 1
      ) WHERE author IS NOT NULL AND author != '';
    `);

    // 3. 添加索引加速按用户查询
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cases_author_user ON cases(author_user_id);
    `);

    console.log('[migration-075] cases.author_user_id 列已创建并迁移历史数据');
  },
};
