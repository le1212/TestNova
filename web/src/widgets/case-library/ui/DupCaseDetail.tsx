/** 查重组内用例正文；会话级缓存避免反复展开同一分组重复请求 */
import { useEffect, useState } from 'react';
import { Button, Tag } from 'antd';
import { CaseExpectedText, CaseListText, stripStepIndex } from '../../../entities/case';
import { fetchCaseBatchContent } from '../api/caseLibrary';
import { PriorityTag } from '../config/caseLibrary';

interface DupCaseContent {
  id: number;
  precondition: string | null;
  steps: string[];
  expected: string | null;
}
const dupContentCache = new Map<number, DupCaseContent>();

/** 查重弹窗的组内用例卡片：保留首条为基线，其余为疑似重复；正文按需批量拉取供人工甄别 */
export default function DupCaseDetail({ cases, deletingIds, onDelete }: {
  cases: Array<{ id: number; external_id: string | null; title: string; priority: string; module: string; updated_at: string; similarity?: number | null }>;
  deletingIds: number[];
  onDelete: (id: number) => void;
}) {
  // cases 引用随每次渲染变化，cacheKey 唯一决定 id 列表
  const cacheKey = cases.map((item) => item.id).join(',');
  const [contents, setContents] = useState<Record<number, DupCaseContent>>({});
  const [settled, setSettled] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    const ids = cacheKey ? cacheKey.split(',').map(Number) : [];
    setContents(Object.fromEntries(ids.filter((id) => dupContentCache.has(id)).map((id) => [id, dupContentCache.get(id)!])));
    setSettled(false);
    setLoadFailed(false);
    const missing = ids.filter((id) => !dupContentCache.has(id));
    if (!missing.length) {
      setSettled(true);
      return;
    }
    let cancelled = false;
    fetchCaseBatchContent(missing)
      .then((data) => {
        const rows: DupCaseContent[] = data.rows || [];
        for (const row of rows) dupContentCache.set(row.id, row);
        if (!cancelled) setContents((prev) => ({ ...prev, ...Object.fromEntries(rows.map((row) => [row.id, row])) }));
      })
      .catch(() => {
        // 失败转入失败态，刷新分组可重试
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setSettled(true);
      });
    return () => { cancelled = true; };
  }, [cacheKey]);

  return (
    <div className="dup-case-list">
      {cases.map((item, index) => {
        const keep = index === 0;
        const content = contents[item.id];
        const precondition = (content?.precondition || '').trim();
        const expected = (content?.expected || '').trim();
        const steps = content?.steps ?? [];
        const hasBody = Boolean(precondition || expected || steps.length);
        return (
          <div key={item.id} className={`dup-case-card${keep ? ' is-keep' : ''}`}>
            <div className="dup-case-card-title">{item.title}</div>
            <div className="dup-case-card-head">
              <Tag color={keep ? 'green' : 'orange'} style={{ marginRight: 0 }}>{keep ? '保留' : '疑似重复'}</Tag>
              <span className="case-no">{item.external_id || `CASE-${String(item.id).padStart(6, '0')}`}</span>
              <span className="muted">{item.module}</span>
              <PriorityTag value={item.priority} />
              {item.similarity != null && <span className="muted">相似 {Math.round(item.similarity * 100)}%</span>}
              <span className="case-time">{item.updated_at?.slice(0, 16)}</span>
              <span style={{ flex: 1 }} />
              {!keep && (
                <Button size="small" type="link" danger loading={deletingIds.includes(item.id)} onClick={() => onDelete(item.id)}>删除</Button>
              )}
            </div>
            <div className="dup-case-card-body">
              {!content ? (
                <span className="muted">{loadFailed ? '内容加载失败，请刷新后重试' : settled ? '内容不可用（用例可能已被删除）' : '内容加载中…'}</span>
              ) : !hasBody ? (
                <span className="muted">该用例暂无正文内容</span>
              ) : (
                <>
                  {precondition && (
                    <div className="dup-case-field">
                      <span className="dup-case-field-label">前置</span>
                      <div className="dup-case-field-text"><CaseListText value={content.precondition} /></div>
                    </div>
                  )}
                  {steps.length > 0 && (
                    <div className="dup-case-field">
                      <span className="dup-case-field-label">步骤</span>
                      <div className="dup-case-field-text">
                        {steps.map((step, stepIndex) => (
                          <div key={`${stepIndex}-${step.slice(0, 12)}`}>{stepIndex + 1}. {stripStepIndex(step)}</div>
                        ))}
                      </div>
                    </div>
                  )}
                  {expected && (
                    <div className="dup-case-field">
                      <span className="dup-case-field-label">预期</span>
                      <div className="dup-case-field-text"><CaseExpectedText value={content.expected} steps={steps} /></div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
