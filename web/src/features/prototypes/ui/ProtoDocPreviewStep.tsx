/** 原型需求草稿：预览、去重校验与落库确认。 */
import { Alert, Button, Input, Select, Space, Spin, Tag } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import { formatSimilarity, prototypeNames } from '../lib/protoDocDraftHelpers';
import type { ProtoDocSection, SectionAction } from '../model/protoDocTypes';

export default function ProtoDocPreviewStep({ flow, plan, local }: { flow: any; plan: any; local: any }) {
  const {
    mode,
    docs,
    targetId,
    draft,
    planByUid,
    decisions,
    planReady,
    planError,
    mergedNotice,
    prototypeGuard,
    updateSection,
    removeSection,
  } = flow;
  const {
    stats,
    conflictByUid,
    conflictItems,
    fixableConflicts,
    refreshPlan,
    changeDecision,
    fixConflictsAsUpdate,
    autoRenameConflicts,
    backToSelect,
    switchToCreateDoc,
    switchToSuggestedDoc,
    boardLabel,
  } = plan;
  const {
  } = local;
  const renderSectionStatus = (section: ProtoDocSection) => {
    const planSection = planByUid[section.uid];
    const decision = decisions[section.uid];
    if (!planSection || !decision) {
      return <span className="proto-draft-section-note">等待校验…</span>;
    }
    const reason = planSection.reason === 'exact_title'
      ? '标题匹配'
      : planSection.reason === 'content_similarity'
        ? `内容相似 ${formatSimilarity(planSection.similarity)}`
        : planSection.reason === 'title_similarity'
          ? `标题相似 ${formatSimilarity(planSection.similarity)}`
          : '';
    if (decision.action === 'update') {
      const titleChanged = section.title.trim() !== (planSection.matched_title || '').trim();
      return (
        <>
          <Tag color="blue">更新</Tag>
          {reason && <Tag>{reason}</Tag>}
          <span className="proto-draft-section-note">
            {titleChanged
              ? `更新「${planSection.matched_title}」：章节标题改为「${section.title.trim()}」，替换正文`
              : `替换「${planSection.matched_title}」正文，章节位置与下级小节保持不变`}
          </span>
        </>
      );
    }
    if (decision.action === 'add') {
      return (
        <>
          <Tag color="green">新增</Tag>
          <span className="proto-draft-section-note">追加到文末，作为新章节写入</span>
        </>
      );
    }
    return (
      <>
        <Tag>{planSection.unchanged ? '内容未变' : '跳过'}</Tag>
        <span className="proto-draft-section-note">{planSection.unchanged ? '与已有章节内容一致，无需写入' : '本次不写入该章节'}</span>
      </>
    );
  };


  return (
<div className="proto-draft-preview">
          {prototypeGuard.conflict && (
            <Alert
              type="error"
              showIcon
              className="proto-draft-preview-alert"
              message={prototypeGuard.conflict === 'mixed_draft'
                ? '本次草稿混入了多个原型的画板'
                : '目标文档与本次草稿不是同一个原型'}
              description={prototypeGuard.conflict === 'mixed_draft'
                ? `画板来自「${prototypeNames(prototypeGuard.draft)}」，一次只能落库一个原型。请返回重选，按原型分别生成。`
                : `文档属于「${prototypeNames(prototypeGuard.target)}」原型，草稿来自「${prototypeNames(prototypeGuard.draft)}」。为避免两个模块的需求混写，请改为新建文档${prototypeGuard.suggestedId ? '，或切换到匹配的文档' : ''}。`}
              action={(
                <Space direction="vertical" size={4}>
                  {prototypeGuard.conflict === 'mixed_draft' ? (
                    <Button size="small" type="primary" onClick={backToSelect}>返回重选</Button>
                  ) : (
                    <>
                      <Button size="small" type="primary" onClick={switchToCreateDoc}>改为新建文档</Button>
                      {prototypeGuard.suggestedId && (
                        <Button size="small" onClick={switchToSuggestedDoc}>切换到匹配文档</Button>
                      )}
                    </>
                  )}
                </Space>
              )}
            />
          )}
          {draft?.failures?.length ? (
            <Alert type="warning" showIcon className="proto-draft-preview-alert" message="部分批次生成失败已跳过" description={draft.failures.join('；')} />
          ) : null}
          {planError ? (
            <Alert
              type="error"
              showIcon
              className="proto-draft-preview-alert"
              message="章节去重校验失败"
              description={planError}
              action={<Button size="small" onClick={refreshPlan}>重试校验</Button>}
            />
          ) : !planReady ? (
            <Alert
              type="info"
              showIcon
              icon={<Spin size="small" />}
              className="proto-draft-preview-alert"
              message="正在与目标文档比对章节…"
              description="同标题或内容高度相似的章节会默认更新原章节，只有真正的新章节才追加。"
            />
          ) : (
            <Alert
              type={stats.writable ? 'info' : 'warning'}
              showIcon
              className="proto-draft-preview-alert"
              message={(
                <div className="proto-draft-summary">
                  <span>{mode === 'append' ? `与「${docs.find((doc: any) => doc.id === targetId)?.name || '目标文档'}」比对完成：` : '草稿校验完成：'}</span>
                  {stats.update > 0 && <Tag color="blue">更新 {stats.update}</Tag>}
                  {stats.add > 0 && <Tag color="green">新增 {stats.add}</Tag>}
                  {stats.unchanged > 0 && <Tag>内容未变 {stats.unchanged}</Tag>}
                  {stats.skip - stats.unchanged > 0 && <Tag>跳过 {stats.skip - stats.unchanged}</Tag>}
                  {mergedNotice > 0 && <Tag color="orange">已合并同标题 {mergedNotice}</Tag>}
                </div>
              )}
              description={(
                <span>
                  {mode === 'append'
                    ? '更新会替换已有章节的正文（章节位置与下级小节保持不变），新增章节追加到文末。'
                    : '确认后创建文档并写入这些章节。'}
                  {!stats.writable ? ' 当前没有需要写入的变更。' : ''}
                </span>
              )}
            />
          )}
          {conflictItems.length > 0 && (
            <Alert
              type="warning"
              showIcon
              className="proto-draft-preview-alert"
              message={`有 ${conflictItems.length} 个章节标题与已有章节重名`}
              description={(
                <div className="proto-draft-conflict">
                  <span>
                    {conflictItems.map((conflict: any) => (conflict.existingTitle ? `${conflict.title}（已有「${conflict.existingTitle}」）` : conflict.title)).join('、')}
                  </span>
                  <Space size={8} wrap>
                    {fixableConflicts.length > 0 && (
                      <Button size="small" type="primary" onClick={fixConflictsAsUpdate}>改为更新同名章节</Button>
                    )}
                    <Button size="small" onClick={autoRenameConflicts}>自动加序号</Button>
                  </Space>
                </div>
              )}
            />
          )}
          <div className="proto-draft-sections">
            {draft?.sections.map((section: any, index: number) => {
              const planSection = planByUid[section.uid];
              const decision = decisions[section.uid] || {
                action: 'skip' as SectionAction,
                targetSectionId: null,
                targetSectionTitle: null,
                manual: false,
              };
              const conflict = conflictByUid.get(section.uid);
              return (
                <div key={section.uid} className="proto-draft-section">
                  <div className="proto-draft-section-head">
                    <Input
                      value={section.title}
                      maxLength={100}
                      prefix={`第 ${index + 1} 章`}
                      status={conflict ? 'error' : undefined}
                      onChange={(event) => updateSection(section.uid, { title: event.target.value })}
                    />
                    <Input
                      className="proto-draft-category"
                      size="small"
                      value={section.category || ''}
                      maxLength={20}
                      placeholder="业务分类"
                      onChange={(event) => updateSection(section.uid, { category: event.target.value })}
                    />
                    <Select
                      className="proto-draft-priority"
                      size="small"
                      value={section.priority || 'P2'}
                      options={['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }))}
                      onChange={(value) => updateSection(section.uid, { priority: value })}
                    />
                    <Select
                      size="small"
                      className="proto-draft-action"
                      value={decision.action}
                      onChange={(value) => changeDecision(section.uid, value)}
                      options={[
                        {
                          value: 'update',
                          label: planSection?.matched_title ? '更新原章节' : '更新（无匹配）',
                          disabled: !planSection?.matched_section_id,
                        },
                        { value: 'add', label: '新增章节' },
                        { value: 'skip', label: '跳过' },
                      ]}
                    />
                    <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => removeSection(section.uid)} />
                  </div>
                  <div className="proto-draft-section-meta">
                    {renderSectionStatus(section)}
                    {section.mergedCount > 0 && <Tag color="orange">已合并 {section.mergedCount} 个同标题章节</Tag>}
                  </div>
                  {conflict && (
                    <div className="proto-draft-section-hint is-error">
                      与已有章节{conflict.existingTitle ? `「${conflict.existingTitle}」` : ''}重名，请改为更新、改名或跳过
                    </div>
                  )}
                  {planSection?.similar_to_index != null && decision.action === 'add' && (
                    <div className="proto-draft-section-hint">
                      与前面的章节内容相似度 {formatSimilarity(planSection.similar_similarity)}，请确认不是重复章节
                    </div>
                  )}
                  {section.board_ids.length > 0 && (
                    <div className="proto-draft-section-boards" title={`来源画板：${boardLabel(section.board_ids)}`}>
                      来源画板：{boardLabel(section.board_ids)}
                    </div>
                  )}
                  <Input.TextArea
                    value={section.content}
                    autoSize={{ minRows: 6, maxRows: 18 }}
                    onChange={(event) => updateSection(section.uid, { content: event.target.value })}
                  />
                </div>
              );
            })}
          </div>
        </div>
  );
}
