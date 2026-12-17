/** 原型域应用服务：draftConfirm。 */
import { normalizeDraftSections, loadDraftTarget, draftPrototypeGuard, prototypeRefsLabel, resolveDraftEndpoint } from './draftPlan.js';
import { requireProjectId, actorName, fail, type PrototypeActor } from './shared.js';
import { randomUUID } from 'node:crypto';
import { asyncDb, now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { normalizeSectionTitle, parseRequirementSections } from '../../requirements/index.js';
import { buildMergedDocument, planDraftMerge, type MergeAppend, type MergeUpdate } from './docMerge.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import * as prototypesRepo from '../repositories/prototypes.js';
import { findRequirementName, PROTO_DOC_DESCRIPTION, protoSectionDescription } from '../../requirements/public.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';


export async function confirmDraftRequirement(
  actor: PrototypeActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const projectId = await requireProjectId(actor, rawProjectId);
  const rawSections = Array.isArray(body?.sections) ? body.sections : [];
  if (!rawSections.length) fail(400, '草稿没有章节，无法落库');
  if (rawSections.length > 200) fail(400, '章节数超过 200 上限，请拆分为多份文档');
  const genPoints = body?.generate_points !== false;
  const sections = normalizeDraftSections(rawSections);
  const targetId = Number(body?.target_requirement_id) || null;
  const target = targetId ? await loadDraftTarget(targetId, projectId) : null;
  let docName = target?.name || '';
  if (!target) {
    docName = String(body?.name || '').trim();
    if (!docName) fail(400, '请填写需求文档名称');
  }
  const existingRaw = String(target?.raw_content || '');
  const existingSections = parseRequirementSections(existingRaw).sections;
  const existingById = new Map(existingSections.map((section) => [section.id, section]));

  // 目标文档可能已被并发编辑：始终按最新原文重算，前端预检结果只作为默认动作
  const plan = planDraftMerge(existingRaw, sections);

  /* ---------- 原型归属守门：禁止把原型 B 的草稿写进原型 A 的文档（需求混写的根因） ---------- */
  const guard = await draftPrototypeGuard(
    projectId,
    actor.id ?? null,
    target?.id ?? null,
    body?.task_id,
    body?.source_board_ids,
    sections,
  );
  if (guard.prototype_conflict === 'mixed_draft') {
    fail(
      400,
      `本次草稿的画板来自多个原型（${prototypeRefsLabel(guard.draft_prototypes)}）。一次只能落库一个原型的需求，请按原型拆分后分别生成`,
    );
  }
  const suggestionByIndex = new Map(plan.sections.map((item) => [item.index, item]));
  // 服务端兜底执行草稿内同标题合并：即使调用方没有消费 plan.merged，也不会写出重复章节或丢失内容
  const mergedAway = new Set(plan.merged.flatMap((group) => group.merge_indexes));
  const mergeByKeep = new Map(plan.merged.map((group) => [group.keep_index, group]));
  const effectiveSections = sections
    .map((section, index) => {
      const group = mergeByKeep.get(index);
      return {
        section: group ? { ...section, content: group.content, board_ids: group.board_ids } : section,
        index,
      };
    })
    .filter((item) => !mergedAway.has(item.index));

  /* ---------- 逐章决定动作：用户显式选择 > 服务端建议 ---------- */
  const updates: MergeUpdate[] = [];
  const appends: MergeAppend[] = [];
  const updateIndexByOldId = new Map<string, number>();
  const targetTitleByOldId = new Map<string, string>();
  const appendIndexes: number[] = [];
  let skippedCount = mergedAway.size;
  effectiveSections.forEach(({ section, index }) => {
    const suggestion = suggestionByIndex.get(index);
    const action = section.action || suggestion?.action || 'add';
    if (action === 'skip') {
      skippedCount += 1;
      return;
    }
    const title = section.title.trim();
    if (!title) fail(400, `第 ${index + 1} 章缺少标题，请补全或跳过`);
    if (!section.content.trim()) fail(400, `第 ${index + 1} 章「${title}」缺少正文，请补全或跳过`);
    if (action === 'update') {
      const targetSectionId = section.target_section_id || suggestion?.matched_section_id || '';
      if (!targetSectionId || !existingById.has(targetSectionId)) {
        fail(400, `第 ${index + 1} 章「${title}」没有可更新的目标章节，请改为新增或跳过`);
      }
      if (updateIndexByOldId.has(targetSectionId)) {
        fail(400, `第 ${index + 1} 章与前面的章节指向同一个目标章节，请合并后再落库`);
      }
      updateIndexByOldId.set(targetSectionId, index);
      if (section.target_section_title) targetTitleByOldId.set(targetSectionId, section.target_section_title);
      updates.push({
        old_section_id: targetSectionId,
        title,
        content: section.content,
        category: section.category || '',
        priority: section.priority || 'P2',
        board_ids: section.board_ids,
      });
      return;
    }
    appendIndexes.push(index);
    appends.push({
      title,
      content: section.content,
      category: section.category || '',
      priority: section.priority || 'P2',
      board_ids: section.board_ids,
    });
  });

  // 并发守卫：目标章节 id 仍存在但标题已被他人改掉时，继续更新会写错章节，要求重新校验
  const changedTarget = [...targetTitleByOldId.entries()].find(([oldId, expectedTitle]) =>
    normalizeSectionTitle(existingById.get(oldId)?.title || '') !== normalizeSectionTitle(expectedTitle)
  );
  if (changedTarget) {
    fail(409, '目标文档的章节结构已变化，请重新校验后再落库', {
      error: '目标文档的章节结构已变化，请重新校验后再落库',
      code: 'target_section_changed',
    });
  }

  if (!updates.length && !appends.length) {
    return {
      noop: true,
      id: target?.id || null,
      name: docName,
      appended: Boolean(target),
      updated: 0,
      added: 0,
      skipped: skippedCount,
      section_count: 0,
      point_count: 0,
      points_updated: 0,
      linked: 0,
      annotations_affected: 0,
      raw_chars: existingRaw.length,
    };
  }

  // 全部跳过 = 无写入：此时即使目标文档归属不匹配也按 noop 收敛，不能把「没有变更」报成冲突
  if (guard.prototype_conflict === 'target_mismatch') {
    const suggestion = guard.suggested_requirement_id
      ? await findRequirementName(guard.suggested_requirement_id)
      : undefined;
    const message = `目标文档《${target?.name || ''}》由「${prototypeRefsLabel(guard.target_prototypes)}」原型生成，本次草稿来自「${prototypeRefsLabel(guard.draft_prototypes)}」。`
      + `为避免不同模块的需求混入同一份文档，请改为新建文档${suggestion?.name ? `，或更新《${suggestion.name}》` : ''}`;
    fail(409, message, {
      error: message,
      code: 'target_prototype_mismatch',
      draft_prototypes: guard.draft_prototypes,
      target_prototypes: guard.target_prototypes,
      prototype_conflict: guard.prototype_conflict,
      suggested_requirement_id: guard.suggested_requirement_id,
    });
  }

  /* ---------- 端归属守门：草稿原型未标端、或目标文档已标其他端时拒绝落库 ---------- */
  const endpointResolution = await resolveDraftEndpoint(projectId, guard, target?.endpoint_id ?? null);
  if (endpointResolution.conflict === 'missing_prototype_endpoint') {
    fail(
      400,
      endpointResolution.prototype_name
        ? `原型「${endpointResolution.prototype_name}」尚未设置适用端：请到「原型库」为该原型选择适用端后再生成需求草稿`
        : '本次草稿没有画板溯源，无法确定适用端：请从原型画板生成草稿，或先给目标文档设置适用端',
    );
  }
  if (endpointResolution.conflict === 'target_endpoint_mismatch') {
    const message = `目标文档《${target?.name || ''}》归属端为「${endpointResolution.target_endpoint?.name || '未标端'}」，本次原型归属「${endpointResolution.endpoint?.name || '未标端'}」。`
      + '为避免不同端的需求混入同一份文档，请改为新建文档或选择同端的文档';
    fail(409, message, {
      error: message,
      code: 'target_endpoint_mismatch',
      target_endpoint: endpointResolution.target_endpoint,
      draft_endpoint: endpointResolution.endpoint,
    });
  }
  const endpoint = endpointResolution.endpoint;
  if (!endpoint) fail(400, '无法确定本次草稿的适用端，请先在原型库设置原型的适用端');

  /* ---------- 标题唯一性校验：最终文档中不允许新增归一化重名标题 ---------- */
  const updateById = new Map(updates.map((update) => [update.old_section_id, update]));
  const finalTitleOf = (section: { id: string; title: string }) => updateById.get(section.id)?.title || section.title;
  const conflicts: Array<{ index: number; title: string; existing_section_id?: string; existing_title?: string }> = [];
  for (const update of updates) {
    const originalTitle = existingById.get(update.old_section_id)?.title || '';
    // 标题没变就不校验：存量文档本来就可能存在重复标题，不能因一次正文更新把用户挡在门外
    if (update.title.trim() === originalTitle.trim()) continue;
    const key = normalizeSectionTitle(update.title);
    if (!key) continue;
    const collidedWith = existingSections.find(
      (section) => section.id !== update.old_section_id && normalizeSectionTitle(finalTitleOf(section)) === key,
    );
    if (collidedWith) {
      conflicts.push({
        index: updateIndexByOldId.get(update.old_section_id) ?? -1,
        title: update.title,
        existing_section_id: collidedWith.id,
        existing_title: collidedWith.title,
      });
    }
  }
  const appendKeys = new Set<string>();
  appends.forEach((append, position) => {
    const key = normalizeSectionTitle(append.title);
    if (!key) return;
    const collidedWith = existingSections.find((section) => normalizeSectionTitle(finalTitleOf(section)) === key);
    if (collidedWith || appendKeys.has(key)) {
      conflicts.push({
        index: appendIndexes[position],
        title: append.title,
        existing_section_id: collidedWith?.id,
        existing_title: collidedWith?.title,
      });
    }
    appendKeys.add(key);
  });
  if (conflicts.length) {
    const titles = [...new Set(conflicts.map((item) => item.title))];
    const message = `以下章节标题与文档已有章节重名：${titles.join('、')}。请改为更新同名章节、改名或跳过后再落库`;
    // 409 + 结构化清单：前端据此提供「改为更新同名章节 / 改名 / 跳过」三种闭环动作
    fail(409, message, {
      error: message,
      code: 'section_title_conflict',
      conflicts: titles,
      conflict_indexes: conflicts.map((item) => item.index),
      conflict_sections: conflicts,
    });
  }

  const built = buildMergedDocument(existingRaw, updates, appends);
  if (built.text.length > 500_000) {
    // 与 documents.ts 手动通道同一阈值与文案，避免两处口径漂移
    fail(400, `需求原文超过 ${500_000} 字符上限，请拆分为多份文档`);
  }

  // 章节↔画板绑定清单：更新章节按旧章节 id 找到写入后的 s-N，新增章节按追加顺序对应。
  // 提前算出，端归属匹配与画板查询共用同一份画板集合。
  const writtenByOldId = new Map(
    built.written.filter((item) => item.kind === 'update' && item.old_section_id).map((item) => [item.old_section_id as string, item]),
  );
  const writtenAppends = built.written.filter((item) => item.kind === 'append');
  const boundSections: Array<{ sectionId: string; title: string; boardIds: number[] }> = [];
  for (const update of updates) {
    const written = writtenByOldId.get(update.old_section_id);
    if (written?.section_id) boundSections.push({ sectionId: written.section_id, title: update.title.trim(), boardIds: update.board_ids });
  }
  appends.forEach((append, position) => {
    const written = writtenAppends[position];
    if (written?.section_id) boundSections.push({ sectionId: written.section_id, title: append.title.trim(), boardIds: append.board_ids });
  });
  const allBoardIds = [...new Set(boundSections.flatMap((item) => item.boardIds))];
  // 更新章节前先统计其上的批注：正文变化后批注需要用户复核（偏移失效时阅读器按引用文本兜底）
  const updatedSectionIds = updates.map((update) => update.old_section_id);
  const annotationsAffected = target && updatedSectionIds.length
    ? await prototypesRepo.countAnnotations(target.id, updatedSectionIds)
    : 0;

  /* ---------- 单事务落库：原文 + 需求点 + 章节重映射 + 画板绑定，半途失败整体回滚 ---------- */
  const persisted = await asyncDb.tx(async (tx) => {
    let requirementId = target?.id || 0;
    if (target) {
      // 文档已标端时与草稿端一致（上方守门已校验）；未标端时由本次草稿补齐，之后的提取/生成不再猜端
      await prototypesRepo.updateRequirementRawContent({
        id: requirementId,
        rawContent: built.text,
        endpointId: endpoint.id,
        updatedAt: now(),
      }, tx);
    } else {
      requirementId = await prototypesRepo.insertRequirementDoc({
        projectId,
        name: docName,
        description: PROTO_DOC_DESCRIPTION,
        createdBy: actorName(actor),
        endpointId: endpoint.id,
        rawContent: built.text,
      }, tx);
    }

    // 章节序号重映射：两阶段改写（临时前缀 → 目标值），避免链式映射在 UNIQUE 上瞬时冲突
    if (built.remapped.length) {
      const token = `remap${randomUUID().replace(/-/g, '')}-`;
      await prototypesRepo.remapSectionReferences(requirementId, built.remapped, token, tx);
    }

    // 需求点：更新章节按旧/新标题匹配已有需求点并同步标题与描述（保住用例关联与覆盖统计）；
    // 未命中时仅在开启「按章节生成需求点」时补建。追加章节同样优先复用同名未映射需求点，避免重复点。
    let pointCount = 0;
    let pointsUpdated = 0;
    const pointRows = await prototypesRepo.listRequirementPoints(requirementId, tx);
    const pointByKey = new Map<string, prototypesRepo.RequirementPointRow[]>();
    for (const row of pointRows) {
      const key = normalizeSectionTitle(row.title);
      if (!key) continue;
      const bucket = pointByKey.get(key);
      if (bucket) bucket.push(row);
      else pointByKey.set(key, [row]);
    }
    const usedPointIds = new Set<number>();
    const findPoint = (keys: string[]) => {
      for (const key of keys) {
        const bucket = pointByKey.get(key);
        if (!bucket) continue;
        const hit = bucket.find((row) => !usedPointIds.has(row.id));
        if (hit) return hit;
      }
      return null;
    };
    let nextSort = pointRows.reduce((max, row) => Math.max(max, Number(row.sort) || 0), 0) + 1;
    const applyPoint = async (
      title: string,
      content: string,
      matchKeys: string[],
      allowInsert: boolean,
      category: string,
      priority: string,
    ) => {
      const description = protoSectionDescription(content);
      const existingPoint = findPoint(matchKeys);
      if (existingPoint) {
        usedPointIds.add(existingPoint.id);
        await prototypesRepo.updateRequirementPoint({
          id: existingPoint.id,
          title,
          description,
          priority,
          category,
          endpointId: endpoint.id,
          updatedAt: now(),
        }, tx);
        pointsUpdated += 1;
        return;
      }
      if (!allowInsert) return;
      await prototypesRepo.insertRequirementPoint({
        requirementId,
        title,
        description,
        priority: priority || 'P2',
        category: category || null,
        endpointId: endpoint.id,
        sort: nextSort,
      }, tx);
      nextSort += 1;
      pointCount += 1;
    };
    for (const update of updates) {
      const originalTitle = existingById.get(update.old_section_id)?.title || '';
      await applyPoint(
        update.title,
        update.content,
        [normalizeSectionTitle(originalTitle), normalizeSectionTitle(update.title)],
        genPoints,
        update.category,
        update.priority,
      );
    }
    for (const append of appends) {
      await applyPoint(
        append.title,
        append.content,
        [normalizeSectionTitle(append.title)],
        genPoints,
        append.category,
        append.priority,
      );
    }
    // 文档级端是单原型文档的权威来源：未参与本次更新的存量需求点同样补齐，避免遗漏点继续让 AI 猜端
    await prototypesRepo.fillMissingPointEndpoints({ requirementId, endpointId: endpoint.id, updatedAt: now() }, tx);

    // 章节↔画板绑定：按写入后的 s-N 建链；更新章节会同时刷新标题快照，改名的章节批注快照同步
    const boardRows = allBoardIds.length
      ? await prototypesRepo.listProjectBoardsByIds(projectId, allBoardIds, tx)
      : [];
    const boardById = new Map(boardRows.map((board) => [board.id, board]));
    let linked = 0;
    let skippedBoards = 0;
    for (const item of boundSections) {
      await prototypesRepo.updateLinkSectionTitle(requirementId, item.sectionId, item.title, tx);
      await prototypesRepo.updateAnnotationSectionTitle(requirementId, item.sectionId, item.title, tx);
      for (const boardId of item.boardIds) {
        const board = boardById.get(boardId);
        if (!board) {
          skippedBoards += 1;
          continue;
        }
        const repointed = await prototypesRepo.repointBoardLink({
          requirementId,
          boardId: board.id,
          sectionId: item.sectionId,
          sectionTitle: item.title,
        }, tx);
        if (repointed > 0) {
          linked += 1;
          continue;
        }
        linked += await prototypesRepo.insertBoardLinkIfAbsent({
          requirementId,
          prototypeId: board.prototype_id,
          boardId: board.id,
          boardName: board.name,
          sectionId: item.sectionId,
          sectionTitle: item.title,
          userId: actor.id || null,
        }, tx);
      }
    }
    return { requirementId, linked, skippedBoards, pointCount, pointsUpdated };
  });

  const { requirementId, linked, skippedBoards, pointCount, pointsUpdated } = persisted;
  scheduleProjectIndex(projectId);
  const updatedCount = updates.length;
  const addedCount = appends.length;
  if (target) {
    logAudit(
      actorName(actor),
      'req_raw_update',
      `req:${requirementId}`,
      `原型草稿更新：${existingRaw.length} → ${built.text.length} 字符，更新 ${updatedCount} 个章节、新增 ${addedCount} 个章节${pointCount ? `、新建 ${pointCount} 个需求点` : ''}${pointsUpdated ? `、同步 ${pointsUpdated} 个需求点` : ''}`,
    );
  } else {
    logAudit(
      actorName(actor),
      'req_create',
      `req:${requirementId}`,
      `从原型草稿新建需求文档「${docName}」，含原文 ${built.text.length} 字符、${addedCount} 个章节${pointCount ? `、${pointCount} 个需求点` : ''}`,
    );
  }
  logAudit(
    actorName(actor),
    'proto_board_bind',
    `req:${requirementId}`,
    `草稿落库自动绑定 ${linked} 条章节-画板关系${skippedBoards ? `，${skippedBoards} 条因画板失效跳过` : ''}`,
  );
  return {
    id: requirementId,
    name: docName,
    appended: Boolean(target),
    updated: updatedCount,
    added: addedCount,
    skipped: skippedCount,
    section_count: updatedCount + addedCount,
    point_count: pointCount,
    points_updated: pointsUpdated,
    linked,
    skipped_boards: skippedBoards,
    annotations_affected: annotationsAffected,
    unlocated: built.unlocated,
    raw_chars: built.text.length,
  };
}

/* ---------- 原文-原型一致性走查 ---------- */

/** 原文-原型一致性走查：逐绑定组对比章节原文与画板图，最新结果按需求 + 原型落 proto_consistency_runs 缓存。 */
