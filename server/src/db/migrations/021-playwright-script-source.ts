import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

export const playwrightScriptSource: Migration = {
  version: 21,
  name: 'add-inline-playwright-script-source',
  up(db) {
    // 旧用例级配置表在场景制重构（083）后已退役且不再进基线；全新库跳过本迁移全部动作
    const exists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='case_automation_configs'`).get();
    if (!exists) return;
    ensureColumns(db, 'case_automation_configs', [
      { name: 'script_source', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'script_language', definition: "TEXT NOT NULL DEFAULT 'javascript'" },
      { name: 'script_format', definition: "TEXT NOT NULL DEFAULT 'module'" },
    ]);
    const rows = db.prepare(`SELECT case_id, ui_steps FROM case_automation_configs WHERE type='ui_steps' AND COALESCE(script_source, '')=''`).all() as Array<{ case_id: number; ui_steps: string }>;
    const generated = rows.map((row) => {
      let steps: any[] = [];
      try { steps = JSON.parse(row.ui_steps || '[]'); } catch { steps = []; }
      const lines = steps.map((step) => {
        const selector = JSON.stringify(String(step?.selector || ''));
        const value = JSON.stringify(step?.value ?? '');
        switch (step?.action) {
          case 'goto': return `  await page.goto(resolveUrl(${value}, variables.BASE_URL), { waitUntil: 'domcontentloaded', timeout: timeout_ms });`;
          case 'click': return `  await page.locator(${selector}).click({ timeout: timeout_ms });`;
          case 'fill': return `  await page.locator(${selector}).fill(String(${value}), { timeout: timeout_ms });`;
          case 'select': return `  await page.locator(${selector}).selectOption(String(${value}), { timeout: timeout_ms });`;
          case 'wait': return `  await page.waitForTimeout(Math.min(Number(${value} || 500), timeout_ms));`;
          case 'assert_text': return `  await expect(page.locator(${selector})).toContainText(String(${value}), { timeout: timeout_ms });`;
          case 'assert_exists': return `  await expect(page.locator(${selector})).toHaveCount(1, { timeout: timeout_ms });`;
          case 'assert_url': return `  await expect(page).toHaveURL(new RegExp(String(${value})));`;
          case 'screenshot': return `  await page.screenshot({ fullPage: true });`;
          default: return `  // Unsupported legacy action: ${String(step?.action || '')}`;
        }
      });
      const source = [
        'export default async function (page, { variables, timeout_ms, expect }) {',
        '  const resolveUrl = (value, base) => /^https?:\\/\\//i.test(String(value)) ? String(value) : `${String(base || "").replace(/\\/$/, "")}/${String(value || "").replace(/^\\//, "")}`;',
        ...lines,
        '}',
        '',
      ].join('\\n');
      return { caseId: row.case_id, source };
    });
    const update = db.prepare(`UPDATE case_automation_configs SET script_source=?, script_language='javascript', script_format='generated_from_steps' WHERE case_id=?`);
    for (const item of generated) update.run(item.source, item.caseId);
  },
};
