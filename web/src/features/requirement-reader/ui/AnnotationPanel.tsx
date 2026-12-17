/** 需求阅读器右侧面板：章节需求点 / 批注线程。 */
import { Button, Input, Segmented, Tag, Tooltip } from 'antd';
import { ArrowLeftOutlined, CheckCircleOutlined, CloseOutlined, DeleteOutlined, PictureOutlined } from '@ant-design/icons';
import type { AnnotationComment, RequirementAnnotation, RequirementPoint } from '../../../entities/requirement';
import { AnnotationAttachStrip, renderMentionText } from './readerParts';
import { ANNOTATION_COLORS } from './annotationConstants';
import { imageFilesFromClipboard } from '../lib/readerText';

export function AnnotationPanel(props: {
  panelTab: 'points' | 'notes';
  setPanelTab: (_tab: 'points' | 'notes') => void;
  annotations: RequirementAnnotation[];
  activeAnnotation: RequirementAnnotation | null;
  setActiveAnnotation: (_annotation: RequirementAnnotation | null) => void;
  setPanelOpen: (_open: boolean) => void;
  activeSection: { title: string; matched: RequirementPoint[] } | null;
  activeId: string | null;
  sectionAnnotations: RequirementAnnotation[];
  onOpenPoint: (_point: RequirementPoint) => void;
  canManageNote: boolean;
  updateAnnotation: (_patch: Partial<RequirementAnnotation>) => Promise<void> | void;
  deleteAnnotation: (_annotation: RequirementAnnotation) => void;
  noteComments: AnnotationComment[];
  replyTo: { id: number; author: string; content: string } | null;
  setReplyTo: (_value: { id: number; author: string; content: string } | null) => void;
  replyText: string;
  setReplyText: (_value: string) => void;
  replyRef: any;
  replySending: boolean;
  replyFiles: { items: any[]; remove: (_uid: string) => void };
  dragTarget: 'note' | 'reply' | null;
  syncMentionQuery: (_value: string, _caret: number | null) => void;
  replyMentionKeys: (_event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  pickMention: (_member: { username: string }) => void;
  mentionCandidates: Array<{ id: number; username: string; display_name: string }>;
  mentionIndex: number;
  stageImageFiles: (_files: File[], _store: any) => void;
  stagedIds: (_store: any) => number[];
  sendNoteReply: () => Promise<void> | void;
  openAnnotation: (_annotation: RequirementAnnotation) => Promise<void> | void;
  message: { success: (_text: string) => void };
  clearMention: () => void;
  dropHandlers: (_target: 'note' | 'reply', _store: any) => Record<string, unknown>;
}) {
  const {
    panelTab, setPanelTab, annotations, activeAnnotation, setActiveAnnotation, setPanelOpen,
    activeSection, activeId, sectionAnnotations, onOpenPoint, canManageNote, updateAnnotation,
    deleteAnnotation, noteComments, replyTo, setReplyTo, replyText, setReplyText, replyRef,
    replySending, replyFiles, dragTarget, syncMentionQuery, replyMentionKeys, pickMention,
    mentionCandidates, mentionIndex, stageImageFiles, stagedIds, sendNoteReply, openAnnotation,
    message, dropHandlers, clearMention,
  } = props;

  return (
    <aside className="req-reader-panel">
      <div className="req-reader-panel-head">
        <Segmented
          size="small"
          value={panelTab}
          onChange={(value) => { setPanelTab(value as 'points' | 'notes'); setActiveAnnotation(null); }}
          options={[
            { label: '需求点', value: 'points' },
            { label: `批注 ${annotations.length}`, value: 'notes' },
          ]}
        />
        <Button size="small" type="text" icon={<CloseOutlined />} onClick={() => setPanelOpen(false)} aria-label="收起面板" />
      </div>

      {panelTab === 'points' ? (
        !activeSection ? (
          <div className="req-reader-empty-note">滚动正文以查看对应需求点</div>
        ) : (
          <>
            <div className="req-reader-panel-title">{activeSection.title}</div>
            {!activeSection.matched.length ? (
              <div className="req-reader-empty-note">该章节未匹配到需求点</div>
            ) : activeSection.matched.map((point) => (
              <button
                type="button"
                key={point.id}
                className="req-reader-point"
                onClick={() => onOpenPoint(point)}
                title="打开需求点详情"
              >
                <span className={`req-reader-point-pri is-${(point.priority || 'P2').toLowerCase()}`}>{point.priority || 'P2'}</span>
                <span className="req-reader-point-title">{point.title}</span>
                <span className={`req-reader-point-cov${(point.case_count || 0) > 0 ? ' is-covered' : ''}`}>
                  {(point.case_count || 0) > 0 ? `覆盖 ${point.case_count}` : '未覆盖'}
                </span>
              </button>
            ))}
          </>
        )
      ) : activeAnnotation ? (
        <>
          <Button size="small" type="text" icon={<ArrowLeftOutlined />} onClick={() => setActiveAnnotation(null)}>返回列表</Button>
          <div className={`req-reader-note-quote is-${activeAnnotation.color}${activeAnnotation.status === 'resolved' ? ' is-resolved' : ''}`}>{activeAnnotation.quote}</div>
          <div className="req-reader-note-meta">
            <b>{activeAnnotation.created_by || '未知'}</b>
            <span>{activeAnnotation.created_at?.slice(0, 16) || ''}</span>
            {activeAnnotation.section_title && <span>· {activeAnnotation.section_title}</span>}
            {activeAnnotation.status === 'resolved' && <Tag color="green">已解决</Tag>}
          </div>
          {canManageNote ? (
            <Input.TextArea
              key={activeAnnotation.id}
              className="req-reader-note-input"
              autoSize={{ minRows: 2, maxRows: 6 }}
              defaultValue={activeAnnotation.note}
              placeholder="补充批注说明…（点击即可修改，失焦自动保存）"
              onBlur={(event) => {
                if (event.target.value !== activeAnnotation.note) {
                  void Promise.resolve(updateAnnotation({ note: event.target.value })).then(() => message.success('批注说明已更新'));
                }
              }}
            />
          ) : (
            activeAnnotation.note && <div className="req-reader-note-text">{renderMentionText(activeAnnotation.note)}</div>
          )}
          <AnnotationAttachStrip items={activeAnnotation.attachments || []} />
          <div className="req-reader-note-colors">
            {ANNOTATION_COLORS.map((item) => (
              <Tooltip key={item.key} title={item.label}>
                <button
                  type="button"
                  className={`req-reader-selbar-dot is-${item.key}${activeAnnotation.color === item.key ? ' is-current' : ''}`}
                  onClick={() => { if (canManageNote) void updateAnnotation({ color: item.key }); }}
                  aria-label={item.label}
                />
              </Tooltip>
            ))}
            <span className="req-reader-note-colors-hint">{canManageNote ? '切换颜色' : '仅作者可改'}</span>
          </div>
          <div className="req-reader-note-actions">
            <Button
              size="small"
              icon={<CheckCircleOutlined />}
              onClick={() => void updateAnnotation({ status: activeAnnotation.status === 'resolved' ? 'open' : 'resolved' })}
            >
              {activeAnnotation.status === 'resolved' ? '重新打开' : '标记已解决'}
            </Button>
            {canManageNote && (
              <Button size="small" danger type="text" icon={<DeleteOutlined />} onClick={() => deleteAnnotation(activeAnnotation)}>删除</Button>
            )}
          </div>
          <div
            className={`req-reader-note-thread${dragTarget === 'reply' ? ' is-dragover' : ''}`}
            {...dropHandlers('reply', replyFiles)}
          >
            {!noteComments.length && <div className="req-reader-empty-note">还没有讨论，写下第一条留言</div>}
            {noteComments.map((comment) => (
              <div className="req-reader-note-comment" key={comment.id}>
                <div className="req-reader-note-comment-head">
                  <b>{comment.author || '未知'}</b>
                  <span className="req-reader-note-comment-tools">
                    {comment.created_at?.slice(5, 16)}
                    <button
                      type="button"
                      className="req-reader-note-comment-reply"
                      onClick={() => { setReplyTo({ id: comment.id, author: comment.author || '未知', content: comment.content }); replyRef.current?.focus({ cursor: 'end' }); }}
                    >
                      回复
                    </button>
                  </span>
                </div>
                {comment.reply_to_id ? <div className="req-reader-note-comment-quote">回复 @{comment.reply_to_author || '未知'}</div> : null}
                {comment.content && <div className="req-reader-note-comment-body">{renderMentionText(comment.content)}</div>}
                <AnnotationAttachStrip items={comment.attachments || []} />
              </div>
            ))}
            {replyTo && (
              <div className="req-reader-note-replying">
                <span>回复 @{replyTo.author}：{replyTo.content.slice(0, 40)}{replyTo.content.length > 40 ? '…' : ''}</span>
                <button type="button" aria-label="取消回复" onClick={() => setReplyTo(null)}><CloseOutlined /></button>
              </div>
            )}
            <AnnotationAttachStrip items={replyFiles.items} onRemove={(item) => replyFiles.remove(item.uid)} />
            <div className="req-reader-note-composer">
              <Input.TextArea
                ref={replyRef}
                autoSize={{ minRows: 2, maxRows: 4 }}
                value={replyText}
                onChange={(event) => { setReplyText(event.target.value); syncMentionQuery(event.target.value, event.target.selectionStart); }}
                onKeyDown={replyMentionKeys}
                onBlur={clearMention}
                onPaste={(event) => { const images = imageFilesFromClipboard(event); if (!images.length) return; event.preventDefault(); stageImageFiles(images, replyFiles); }}
                placeholder="回复讨论…（@ 可提及成员，可粘贴 / 拖入图片）"
              />
              {mentionCandidates.length > 0 && (
                <div className="req-reader-mention-pop">
                  {mentionCandidates.map((member, index) => (
                    <button
                      type="button"
                      key={member.id}
                      className={index === mentionIndex ? 'is-active' : ''}
                      onMouseDown={(event) => { event.preventDefault(); pickMention(member); }}
                    >
                      <b>{member.display_name}</b>
                      <span>@{member.username}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="req-reader-note-reply-actions">
              <label className="req-reader-note-upload" title="添加图片">
                <PictureOutlined />
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
                  multiple
                  hidden
                  onChange={(event) => { stageImageFiles([...(event.target.files || [])], replyFiles); event.target.value = ''; }}
                />
              </label>
              <Button size="small" type="primary" loading={replySending} disabled={!replyText.trim() && !stagedIds(replyFiles).length} onClick={() => void sendNoteReply()}>回复</Button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="req-reader-panel-title">{activeSection ? activeSection.title : '本章批注'}</div>
          {!activeId ? (
            <div className="req-reader-empty-note">滚动正文以查看该章节批注</div>
          ) : !sectionAnnotations.length ? (
            <div className="req-reader-empty-note">本章暂无批注：选中正文文字即可划重点或写批注</div>
          ) : sectionAnnotations.map((item) => (
            <button
              type="button"
              key={item.id}
              className={`req-reader-note-item is-${item.color}${item.status === 'resolved' ? ' is-resolved' : ''}`}
              onClick={() => void openAnnotation(item)}
            >
              <span className="req-reader-note-item-quote">{item.quote}</span>
              <span className="req-reader-note-item-meta">
                {item.created_by}
                {item.note ? ` · ${item.note.slice(0, 30)}${item.note.length > 30 ? '…' : ''}` : ' · 仅划重点'}
                {item.comment_count ? ` · ${item.comment_count} 条回复` : ''}
              </span>
            </button>
          ))}
        </>
      )}
    </aside>
  );
}
