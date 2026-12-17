/** 需求业务场景写访问：场景主表与步骤表的创建、更新、删除。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ScenarioAccessRow {
  id: number;
  requirement_id: number;
  project_id: number;
}

export async function findScenarioAccess(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ScenarioAccessRow | undefined> {
  return database.get<ScenarioAccessRow>(
    `SELECT s.id, s.requirement_id, r.project_id FROM requirement_scenarios s
     JOIN requirements r ON r.id = s.requirement_id WHERE s.id = ?`,
    [scenarioId],
  );
}

export async function nextScenarioSort(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ s: number }>(
    `SELECT COALESCE(MAX(sort), 0) AS s FROM requirement_scenarios WHERE requirement_id = ?`,
    [requirementId],
  );
  return Number(row?.s || 0) + 1;
}

export async function insertScenario(
  input: { requirementId: number; name: string; kind: string; description: string; sort: number },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_scenarios (requirement_id, name, kind, description, sort) VALUES (?, ?, ?, ?, ?)`,
    [input.requirementId, input.name, input.kind, input.description, input.sort],
  );
  return Number(result.lastInsertRowid);
}

export async function updateScenario(
  scenarioId: number,
  input: { name: string; kind: string; description: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirement_scenarios SET name = ?, kind = ?, description = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.kind, input.description, input.updatedAt, scenarioId],
  );
}

export async function deleteScenario(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM requirement_scenarios WHERE id = ?`, [scenarioId]);
}

export async function deleteScenarioItems(
  scenarioId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM requirement_scenario_items WHERE scenario_id = ?`, [scenarioId]);
}

export async function insertScenarioItem(
  input: { scenarioId: number; requirementPointId: number | null; label: string; position: number },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_scenario_items (scenario_id, requirement_point_id, label, position) VALUES (?, ?, ?, ?)`,
    [input.scenarioId, input.requirementPointId, input.label, input.position],
  );
}
