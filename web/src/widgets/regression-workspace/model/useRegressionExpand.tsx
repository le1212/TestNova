/** 变更回归：推送行内展开与轮询刷新。 */
import { type Key } from 'react';
import { Spin, Tag } from 'antd';
import { getGitlabPush } from '../../../entities/gitlab';
import { FILE_CHANGE_META } from '../../../entities/gitlab';
import { EXPAND_COMMIT_LIMIT, EXPAND_FILE_LIMIT, formatDateTime } from './regressionShared';
import type { useRegressionData } from './useRegressionData';
import type { useRegressionReview } from './useRegressionReview';
import type { useRegressionConfig } from './useRegressionConfig';

export function useRegressionExpand(
  data: ReturnType<typeof useRegressionData>,
  review: ReturnType<typeof useRegressionReview>,
  config: ReturnType<typeof useRegressionConfig>,
) {
  const {
    setExpandedPushKeys,
    expandData,
    setExpandData,
    expandFetchingRef,
    message,
  } = { ...data, ...review, ...config };
  const handleExpandRows = (keys: readonly Key[]) => {
    setExpandedPushKeys([...keys]);
    for (const key of keys) {
      const pushId = Number(key);
      if (expandData[pushId] || expandFetchingRef.current.has(pushId)) continue;
      expandFetchingRef.current.add(pushId);
      void (async () => {
        try {
          const { data } = await getGitlabPush(pushId);
          setExpandData((prev) => ({ ...prev, [pushId]: { commits: data.commits || [], files: data.files || [] } }));
        } catch {
          // 全局请求拦截器已提示；收起再展开即可重试
        } finally {
          expandFetchingRef.current.delete(pushId);
        }
      })();
    }
  };

  const renderPushExpand = (row: any) => {
    const data = expandData[Number(row.id)];
    if (!data) {
      return <div className="regression-expand-loading"><Spin size="small" /><span className="regression-muted">加载提交记录…</span></div>;
    }
    const commits = data.commits.slice(0, EXPAND_COMMIT_LIMIT);
    const files = data.files.slice(0, EXPAND_FILE_LIMIT);
    return (
      <div className="regression-expand">
        <div className="regression-expand-title">提交记录（{data.commits.length}）</div>
        {commits.length ? (
          <div className="regression-expand-rows">
            {commits.map((commit: any) => (
              <div className="regression-expand-row" key={commit.id}>
                <span className="regression-mono">{String(commit.sha || '').slice(0, 8)}</span>
                <span className="regression-expand-main" title={commit.message || commit.title}>{commit.title || String(commit.message || '').split('\n')[0] || '—'}</span>
                <span className="regression-muted">{commit.author_name || '—'}</span>
                <span className="regression-muted">{formatDateTime(commit.committed_at)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="regression-expand-rows"><span className="regression-muted">无提交记录（分支删除等事件）</span></div>
        )}
        {data.commits.length > commits.length && <div className="regression-expand-more">仅显示前 {commits.length} 条提交，全部内容见「评审」抽屉</div>}
        <div className="regression-expand-title">变更文件（{data.files.length}）{!row.files_complete && <Tag color="warning">明细不完整</Tag>}</div>
        {files.length ? (
          <div className="regression-expand-rows">
            {files.map((file: any) => {
              const meta = FILE_CHANGE_META[file.change_type] || FILE_CHANGE_META.modified;
              return (
                <div className="regression-expand-row" key={file.id}>
                  <Tag color={meta.color}>{meta.label}</Tag>
                  <span className="regression-expand-main regression-mono" title={file.path}>{file.path}</span>
                  <span className="regression-mono regression-expand-add">+{file.additions}</span>
                  <span className="regression-mono regression-expand-del">-{file.deletions}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="regression-expand-rows"><span className="regression-muted">无文件明细</span></div>
        )}
        {data.files.length > files.length && <div className="regression-expand-more">仅显示前 {files.length} 个文件，全部清单见「评审」抽屉</div>}
      </div>
    );
  };


  return {
    handleExpandRows, renderPushExpand,
  };
}
