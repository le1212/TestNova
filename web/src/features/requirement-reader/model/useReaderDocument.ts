/** 需求阅读器：章节解析、覆盖派生、检索匹配与原型绑定。 */
import { useEffect, useMemo, useState } from 'react';
import type { RequirementAnnotation, RequirementDocument, RequirementPoint } from '../../../entities/requirement';
import { parseRequirementSections } from '../../../entities/requirement';
import type { ReaderSection } from '../../../entities/requirement';
import { matchSectionPoints, normalizeText, type NormalizedPoint } from '../lib/readerText';
import { readReaderPrototypeLinks, type ReaderProtoLink } from '../api/reader';

export type SectionState = 'unmapped' | 'uncovered' | 'partial' | 'covered';

/** 章节 + 覆盖度派生信息 */
export type ReaderSectionModel = ReaderSection & {
  matched: RequirementPoint[];
  coveredCount: number;
  state: SectionState;
};


export function useReaderDocument(input: {
  doc: RequirementDocument | null;
  points: RequirementPoint[];
  open: boolean;
  query: string;
  uncoveredOnly: boolean;
  hitsOnly: boolean;
  notesOnly: boolean;
  annotationsBySection: Map<string, RequirementAnnotation[]>;
}) {
  const { doc, points, open, query, uncoveredOnly, hitsOnly, notesOnly, annotationsBySection } = input;
  const [debouncedQuery, setDebouncedQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const { lead, sections } = useMemo(
    () => parseRequirementSections(doc?.raw_content || ''),
    [doc?.raw_content]
  );

  const model = useMemo<ReaderSectionModel[]>(() => {
    // 需求点标题只归一化一次，避免「章节数 × 需求点数」次正则
    const normalizedPoints: NormalizedPoint[] = points.map((point) => ({ id: point.id, title: normalizeText(point.title), point }));
    return sections.map((section) => {
      const matched = matchSectionPoints(normalizeText(section.title), normalizedPoints);
      const coveredCount = matched.filter((point) => (point.case_count || 0) > 0).length;
      const state: SectionState = !matched.length
        ? 'unmapped'
        : coveredCount === 0 ? 'uncovered' : coveredCount < matched.length ? 'partial' : 'covered';
      return { ...section, matched, coveredCount, state };
    });
  }, [sections, points]);

  const indexById = useMemo(() => new Map(model.map((section, index) => [section.id, index])), [model]);

  const stateById = useMemo(() => new Map(model.map((section) => [section.id, section])), [model]);

  const uncoveredCount = model.filter((section) => section.state === 'uncovered' || section.state === 'partial').length;

  /**
   * 原文中没有对应章节的需求点：导入后手动补充的点通常落在这里，明确计数让缺口可见而非静默丢失。
   * 无原文时不提示（阅读器本身已是「补充原文」空态）；有原文却拆不出章节时，全部需求点都算未映射。
   */
  const unmappedPointCount = useMemo(() => {
    if (!doc?.raw_content || !points.length) return 0;
    const mappedIds = new Set<number>();
    for (const section of model) {
      for (const point of section.matched) mappedIds.add(point.id);
    }
    return points.filter((point) => !mappedIds.has(point.id)).length;
  }, [doc?.raw_content, model, points]);

  const matchCounts = useMemo(() => {
    const needle = debouncedQuery.trim().toLowerCase();
    const map = new Map<string, number>();
    if (!needle) return map;
    for (const section of model) {
      const text = `${section.title}\n${section.body}`.toLowerCase();
      let cursor = 0;
      let hits = 0;
      while ((cursor = text.indexOf(needle, cursor)) !== -1) {
        hits++;
        cursor += needle.length;
      }
      if (hits) map.set(section.id, hits);
    }
    return map;
  }, [model, debouncedQuery]);
  const totalHits = [...matchCounts.values()].reduce((sum, n) => sum + n, 0);

  const [protoLinks, setProtoLinks] = useState<ReaderProtoLink[]>([]);

  useEffect(() => {
    if (!open || !doc?.id) {
      setProtoLinks([]);
      return;
    }
    let alive = true;
    readReaderPrototypeLinks(doc.id)
      .then(({ data }) => { if (alive) setProtoLinks(data); })
      .catch(() => { if (alive) setProtoLinks([]); });
    return () => { alive = false; };
  }, [open, doc?.id]);

  /** 章节 id → 绑定画板（无图绑定不进条：既无缩略也无原图时没有可展示内容，保留只会渲染空占位） */
  const protoLinksBySection = useMemo(() => {
    const map = new Map<string, ReaderProtoLink[]>();
    for (const link of protoLinks) {
      if (!link.thumb_url && !link.image_url) continue;
      const list = map.get(link.section_id) || [];
      list.push(link);
      map.set(link.section_id, list);
    }
    return map;
  }, [protoLinks]);
  /** 文档级绑定（未选章节）：展示在正文最顶部，作为整份文档的视觉索引 */
  const docLevelProtoLinks = useMemo(() => protoLinks.filter((link) => !link.section_id && (link.thumb_url || link.image_url)), [protoLinks]);

  /** 目录可见项：默认整棵树；「只看未覆盖 / 只看命中 / 只看批注」时拍平为对应章节列表。 */
  const tocItems = useMemo(() => {
    const withBreadcrumb = (section: typeof model[number]) => {
      const path: string[] = [];
      let parentId = section.parentId;
      while (parentId) {
        const parent = stateById.get(parentId);
        if (!parent) break;
        path.unshift(parent.title);
        parentId = parent.parentId;
      }
      return path.join(' / ');
    };
    const decorate = (section: typeof model[number]) => ({
      section,
      breadcrumb: (uncoveredOnly || hitsOnly || notesOnly) ? withBreadcrumb(section) : '',
      hitCount: matchCounts.get(section.id) || 0,
      notesCount: (annotationsBySection.get(section.id) || []).length,
      boardsCount: (protoLinksBySection.get(section.id) || []).length,
    });
    if (uncoveredOnly) {
      return model.filter((section) => section.state === 'uncovered' || section.state === 'partial').map(decorate);
    }
    if (hitsOnly) {
      return model.filter((section) => (matchCounts.get(section.id) || 0) > 0).map(decorate);
    }
    if (notesOnly) {
      return model.filter((section) => (annotationsBySection.get(section.id) || []).length > 0).map(decorate);
    }
    return model.map(decorate);
  }, [model, uncoveredOnly, hitsOnly, notesOnly, stateById, matchCounts, annotationsBySection, protoLinksBySection]);


  return {
    lead, model, indexById, stateById, uncoveredCount, unmappedPointCount,
    debouncedQuery, matchCounts, totalHits, protoLinksBySection, docLevelProtoLinks, tocItems,
  };
}
