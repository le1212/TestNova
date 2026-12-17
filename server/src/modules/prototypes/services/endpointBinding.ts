/**
 * 原型 → 适用端的权威归属。
 *
 * 端归属的事实来源是原型上的显式字段（prototypes.endpoint_id），名称匹配只作为新建/迁移时的
 * 一次性建议。任何需要端的地方（草稿落库、测试点提取、用例生成、RAG 检索）都必须读取本模块，
 * 不允许再各自用「原型名包含端名」推导，否则后台原型（名称不含「运营管理」）会静默丢失端，
 * AI 只能从项目端清单里猜，最终把管理端需求写成小程序操作。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { matchEndpointInText, type EndpointRef } from '../../requirements/index.js';
import {
  findProjectEndpointRef,
  findPrototypeEndpointState,
  listDerivedDocumentEndpoints,
  listProjectEndpointRefs,
  listPrototypeDocuments,
  updateDocumentPointEndpoints,
  updatePrototypeEndpointId,
  updateRequirementEndpointId,
} from '../repositories/prototypes.js';

export interface PrototypeEndpointResolution {
  endpoint: EndpointRef | null;
  /** explicit = 原型字段；name = 原型名匹配；document = 该原型独占的文档已标端 */
  source: 'explicit' | 'name' | 'document' | 'none';
  prototype: { id: number; name: string };
}

export interface PrototypeEndpointPropagation {
  changed: boolean;
  previous_endpoint_id: number | null;
  endpoint: EndpointRef | null;
  /** 单原型文档：端已同步的份数 */
  documents_updated: number;
  /** 因文档已标了其他端而保留原值的份数 */
  documents_skipped: number;
  /** 单原型文档里补齐/同步端的需求点数 */
  points_updated: number;
  /** 混装文档：绑定多个原型，不能按单一原型自动改端，需先清理 */
  mixed_documents: number;
}

export async function projectEndpointRows(projectId: number, database: AsyncQueryable = asyncDb): Promise<EndpointRef[]> {
  return listProjectEndpointRefs(projectId, database);
}

export async function endpointById(
  projectId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<EndpointRef | null> {
  if (!endpointId) return null;
  return (await findProjectEndpointRef(projectId, endpointId, database)) || null;
}

/**
 * 解析原型端：显式字段优先（且必须属于当前项目）；字段为空时用名称匹配兜底；
 * 名称也对不上时，继承「该原型独占、且端唯一」的文档端。三条来源都没有才返回 none，
 * 由人工在原型库确认，绝不由调用方猜。
 */
export async function resolvePrototypeEndpoint(
  projectId: number,
  prototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<PrototypeEndpointResolution | null> {
  const prototype = await findPrototypeEndpointState(prototypeId, projectId, database);
  if (!prototype) return null;
  const explicit = await endpointById(projectId, prototype.endpoint_id == null ? null : Number(prototype.endpoint_id), database);
  if (explicit) return { endpoint: explicit, source: 'explicit', prototype: { id: prototype.id, name: prototype.name } };
  const byName = matchEndpointInText(prototype.name, await projectEndpointRows(projectId, database));
  if (byName) return { endpoint: byName, source: 'name', prototype: { id: prototype.id, name: prototype.name } };
  // 最后兜底：如果这个原型独占的文档已经人工标端，且所有这类文档指向同一个端，继承该端。
  // 只认「单一原型文档」——混装文档的端不可信，也绝不把多份文档的不同端折中。
  const derived = await listDerivedDocumentEndpoints(projectId, prototypeId, database);
  if (derived.length === 1) {
    return { endpoint: derived[0], source: 'document', prototype: { id: prototype.id, name: prototype.name } };
  }
  return { endpoint: null, source: 'none', prototype: { id: prototype.id, name: prototype.name } };
}

/** 新建原型后的自动建议：名称/独占文档能确定端就写入显式字段，确定不了保持 NULL（前端提示人工确认）。 */
export async function autoBindPrototypeEndpoint(
  projectId: number,
  prototypeId: number,
  database: AsyncDatabase = asyncDb,
): Promise<EndpointRef | null> {
  const resolution = await resolvePrototypeEndpoint(projectId, prototypeId, database);
  if (!resolution?.endpoint) return null;
  if (resolution.source === 'explicit') return resolution.endpoint;
  await updatePrototypeEndpointId(prototypeId, resolution.endpoint.id, database);
  return resolution.endpoint;
}

/**
 * 设置原型端并传播到「只绑定了这一个原型」的文档与需求点：
 * - 文档端：NULL 或等于旧原型端时才跟随；人工标了其他端的文档保留原值并计入 skipped；
 * - 需求点端：同样只补 NULL / 旧端，不覆盖人工点级归属；
 * - 混装文档（绑定多个原型）一律不动，必须先在端归属治理里清理外来原型内容。
 */
export async function setPrototypeEndpoint(
  projectId: number,
  prototypeId: number,
  endpointId: number | null,
  database: AsyncDatabase = asyncDb,
): Promise<PrototypeEndpointPropagation> {
  const prototype = await findPrototypeEndpointState(prototypeId, projectId, database);
  if (!prototype) throw new Error('原型不存在或不属于当前项目');
  const next = endpointId == null ? null : await endpointById(projectId, endpointId, database);
  if (endpointId != null && !next) throw new Error('适用端不存在或不属于当前项目');
  const previous = prototype.endpoint_id == null ? null : Number(prototype.endpoint_id);
  const changed = previous !== (next?.id ?? null);
  const result: PrototypeEndpointPropagation = {
    changed,
    previous_endpoint_id: previous,
    endpoint: next,
    documents_updated: 0,
    documents_skipped: 0,
    points_updated: 0,
    mixed_documents: 0,
  };
  if (!changed) return result;

  await database.tx(async (tx) => {
    await updatePrototypeEndpointId(prototypeId, next?.id ?? null, tx);

    const documents = await listPrototypeDocuments(projectId, prototypeId, tx);
    for (const document of documents) {
      if (Number(document.prototype_count) !== 1) {
        result.mixed_documents += 1;
        continue;
      }
      const current = document.endpoint_id == null ? null : Number(document.endpoint_id);
      if (current != null && (previous == null || current !== previous)) {
        result.documents_skipped += 1;
        continue;
      }
      if (current === (next?.id ?? null)) continue;
      await updateRequirementEndpointId(document.id, next?.id ?? null, tx);
      result.documents_updated += 1;
      // 需求点只补 NULL / 旧端：点级人工归属优先
      result.points_updated += await updateDocumentPointEndpoints(document.id, next?.id ?? null, previous, tx);
    }
  });
  return result;
}
