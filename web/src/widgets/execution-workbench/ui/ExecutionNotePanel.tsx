/** 执行工作台右栏：备注编辑/预览、缺陷关联、结果按钮与上/下一条导航。 */
import { AutoComplete, Button, Image, Input, Progress, Space, Spin, Tooltip } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, BugOutlined, CloseCircleOutlined, DeleteOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import { buildAttachmentUrl, composeNote, getExecutionResult } from '../config/executionWorkbench';
import { markdownComponents } from './markdownComponents';
import type { ExecutionWorkbenchModel } from '../model/useExecutionWorkbench';
import type { ExecutionWorkbenchActions } from '../model/useExecutionActions';

interface ExecutionNotePanelProps {
  wb: ExecutionWorkbenchModel;
  actions: ExecutionWorkbenchActions;
}

export function ExecutionNotePanel({ wb, actions }: ExecutionNotePanelProps) {
  const {
    draft,
    savedNote,
    noteMode,
    setNoteMode,
    roundWritable,
    defectOptions,
    record,
    linkedDefectId,
    stateMap,
    caseItem,
    noteScrollRef,
    submittingResult,
    saving,
    currentResult,
    idx,
    findPrevInScope,
    findNextInScope,
  } = wb;
  const { noteUploads, cancelNoteUpload, onNotePaste, onNoteChange, removeDraftImage } = actions;
  const { onDefectSearch, onDefectSelect, onDefectClear, createDefectFromCurrent, openLinkedDefect, submitResult, chooseFailedResult, goTo } = actions;

  const prevScopeIndex = findPrevInScope(idx);
  const nextScopeIndex = findNextInScope(idx);
  const previewNote = composeNote(draft);
  const resultBtn = (result: string, label: string) => (
    <Button
      key={result}
      className={`exec-result-btn exec-result-btn--${result}${currentResult.current === result || submittingResult === result ? ' is-selected' : ''}`}
      loading={submittingResult === result}
      disabled={!roundWritable || (saving && submittingResult !== result)}
      onClick={() => result === 'failed' ? chooseFailedResult() : submitResult(result)}
    >
      {label}
    </Button>
  );

  return (
    <aside className="exec-action-panel" aria-label="执行操作">
      <div className="exec-note-panel" ref={noteScrollRef}>
        <div className="exec-panel-heading">
          <span>备注</span>
          <Space size={4}>
            {!savedNote && <span style={{ color: '#d98e32', fontSize: 12 }}>未提交</span>}
            <Button
              type={noteMode === 'preview' ? 'primary' : 'text'}
              size="small"
              onClick={() => setNoteMode(noteMode === 'edit' ? 'preview' : 'edit')}
            >
              {noteMode === 'edit' ? '预览' : '编辑'}
            </Button>
          </Space>
        </div>
        {noteMode === 'edit' ? (
          <>
            <Input.TextArea
              rows={7}
              value={draft.note}
              placeholder="记录实际执行情况、缺陷现象或阻塞/跳过原因；失败、阻塞、跳过时必填。支持 Markdown，可直接粘贴截图"
              onChange={(e) => onNoteChange(e.target.value)}
              onPaste={onNotePaste}
              disabled={!roundWritable}
            />
            {draft.images.length > 0 && (
              <div className="exec-note-images">
                {draft.images.map((img, index) => (
                  <div className="exec-note-image-item" key={img.stored_name}>
                    <Image src={buildAttachmentUrl(img.stored_name)} alt={img.filename} height={64} preview={{ mask: '预览' }} />
                    {roundWritable && (
                      <Button
                        size="small"
                        type="text"
                        danger
                        className="exec-note-image-remove"
                        icon={<DeleteOutlined />}
                        aria-label="移除图片"
                        onClick={() => removeDraftImage(index)}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            {noteUploads.length > 0 && (
              <div className="exec-note-images">
                {noteUploads.map((task) => (
                  <div className="exec-note-upload-item" key={task.uid}>
                    {task.percent >= 100 ? (
                      <div className="exec-note-upload-processing"><Spin size="small" /><span>处理中</span></div>
                    ) : (
                      <Progress type="circle" percent={task.percent} size={64} strokeWidth={8} />
                    )}
                    <span className="exec-note-upload-name" title={task.name}>{task.name}</span>
                    <Tooltip title="取消上传">
                      <Button size="small" type="text" danger className="exec-note-image-remove" icon={<CloseCircleOutlined />} aria-label="取消上传" onClick={() => cancelNoteUpload(task.uid)} />
                    </Tooltip>
                  </div>
                ))}
              </div>
            )}
            <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
              备注和缺陷链接会随判定结果一并保存。
            </div>
          </>
        ) : (
          <div className="exec-note-preview-panel">
            {previewNote ? (
              <div className="msg-markdown exec-note-preview">
                <ReactMarkdown components={markdownComponents}>{previewNote}</ReactMarkdown>
              </div>
            ) : (
              <span className="muted">暂无内容</span>
            )}
          </div>
        )}

        <div className="exec-defect-field-label">缺陷关联</div>
        <AutoComplete
          style={{ width: '100%' }}
          value={draft.defectId ? draft.defectLabel : draft.defectUrl}
          options={defectOptions}
          allowClear
          placeholder="输入编号或标题搜索已有缺陷，或粘贴外链"
          onSearch={onDefectSearch}
          onSelect={onDefectSelect}
          onClear={onDefectClear}
          disabled={!roundWritable}
        />
        {getExecutionResult(caseItem ? stateMap[caseItem.key] : undefined, record) === 'failed' && (
          <Button
            block
            icon={<BugOutlined />}
            className="exec-create-defect"
            onClick={linkedDefectId ? openLinkedDefect : createDefectFromCurrent}
            disabled={!linkedDefectId && !roundWritable}
          >
            {linkedDefectId ? '在新标签页打开已关联缺陷' : '在新标签页创建内部缺陷'}
          </Button>
        )}
      </div>

      <div className="exec-result-panel">
        <div className="exec-panel-heading">
          <span>执行结果</span>
        </div>
        <div className="exec-result-actions">
          {resultBtn('passed', '通过')}
          {resultBtn('failed', '失败')}
          {resultBtn('blocked', '阻塞')}
          {resultBtn('skipped', '跳过')}
        </div>
        <div className="exec-result-hint">保存后自动进入下一条 · 快捷键 P / F / B / S</div>
      </div>

      <div className="exec-navigation-actions">
        <Button block disabled={prevScopeIndex < 0} onClick={() => goTo(prevScopeIndex)}>
          <ArrowLeftOutlined /> 上一条
        </Button>
        <Button block type="primary" disabled={nextScopeIndex < 0} onClick={() => goTo(nextScopeIndex)}>
          下一条 <ArrowRightOutlined />
        </Button>
      </div>
    </aside>
  );
}
