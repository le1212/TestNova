import type { Database } from './migrationUtils.js';
import { coreSchema } from './schema/core.js';
import { requirementsSchema } from './schema/requirements.js';
import { executionSchema } from './schema/execution.js';
import { defectsSchema } from './schema/defects.js';
import { automationSchema } from './schema/automation.js';
import { collaborationSchema } from './schema/collaboration.js';
import { aiSchema } from './schema/ai.js';
import { platformSchema } from './schema/platform.js';
import { apiTestSchema } from './schema/apiTest.js';

/**
 * 新库基线：按业务域拆分的 CREATE TABLE / CREATE INDEX。
 * 只建缺失表与索引，不写业务数据；存量库的演进由 db/migrations 负责。
 * 新增表/列只写迁移，不再回写本基线（见 AGENTS.md §2.5）。
 * 调用顺序按外键依赖：core → requirements → execution → defects → automation
 * → collaboration → ai → platform → apiTest。
 */
export function initializeSchema(db: Database): void {
  const apply = db.transaction(() => {
    coreSchema(db);
    requirementsSchema(db);
    executionSchema(db);
    defectsSchema(db);
    automationSchema(db);
    collaborationSchema(db);
    aiSchema(db);
    platformSchema(db);
    apiTestSchema(db);
  });
  apply();
}
