/** 需求阅读器：选中文字后的悬浮划重点/批注条。 */
import { Button, Input, Tooltip } from 'antd';
import { CloseOutlined, HighlightOutlined, MessageOutlined } from '@ant-design/icons';
import { AnnotationAttachStrip } from './readerParts';
import { ANNOTATION_COLORS } from './annotationConstants';
import { imageFilesFromClipboard } from '../lib/readerText';
import type { AnnotationColor } from '../../../entities/requirement';

export function SelectionBar(props: {
  selectionBar: { x: number; y: number } | null;
  composing: boolean;
  setComposing: (_value: boolean) => void;
  selbarBox: { width: number; height: number };
  selbarRef: any;
  dragTarget: 'note' | 'reply' | null;
  dropHandlers: (_target: 'note' | 'reply', _store: any) => Record<string, unknown>;
  noteFiles: { items: any[]; remove: (_uid: string) => void };
  noteDraft: string;
  setNoteDraft: (_value: string) => void;
  stageImageFiles: (_files: File[], _store: any) => void;
  noteColor: AnnotationColor;
  setNoteColor: (_color: AnnotationColor) => void;
  clearSelection: () => void;
  createAnnotation: (_color: AnnotationColor, _note: string) => Promise<void> | void;
}) {
  const {
    selectionBar, composing, setComposing, selbarBox, selbarRef, dragTarget, dropHandlers,
    noteFiles, noteDraft, setNoteDraft, stageImageFiles, noteColor, setNoteColor,
    clearSelection, createAnnotation,
  } = props;

  if (!selectionBar) return null;
  return (
    <div
      ref={selbarRef}
      className={`req-reader-selbar${composing ? ' is-composing' : ''}${dragTarget === 'note' ? ' is-dragover' : ''}`}
      style={{
        left: Math.max(12, Math.min(selectionBar.x - selbarBox.width / 2, window.innerWidth - selbarBox.width - 12)),
        top: Math.max(64, selectionBar.y - selbarBox.height - 10),
      }}
      {...(composing ? dropHandlers('note', noteFiles) : {})}
    >
      {composing ? (
        <>
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 4 }}
            value={noteDraft}
            onChange={(event) => setNoteDraft(event.target.value)}
            onPaste={(event) => { const images = imageFilesFromClipboard(event); if (!images.length) return; event.preventDefault(); stageImageFiles(images, noteFiles); }}
            placeholder="写下你的批注…（可粘贴 / 拖入图片）"
          />
          <AnnotationAttachStrip items={noteFiles.items} onRemove={(item) => noteFiles.remove(item.uid)} />
          <div className="req-reader-selbar-actions">
            <span className="req-reader-selbar-colors">
              {ANNOTATION_COLORS.map((item) => (
                <Tooltip key={item.key} title={item.label}>
                  <button
                    type="button"
                    className={`req-reader-selbar-dot is-${item.key}${noteColor === item.key ? ' is-current' : ''}`}
                    onClick={() => setNoteColor(item.key)}
                    aria-label={item.label}
                  />
                </Tooltip>
              ))}
            </span>
            <Button size="small" onClick={clearSelection}>取消</Button>
            <Button size="small" type="primary" onClick={() => void createAnnotation(noteColor, noteDraft.trim())}>保存批注</Button>
          </div>
        </>
      ) : (
        <>
          <span className="req-reader-selbar-hint"><HighlightOutlined /> 划重点</span>
          {ANNOTATION_COLORS.map((item) => (
            <Tooltip key={item.key} title={item.label}>
              <button
                type="button"
                className={`req-reader-selbar-dot is-${item.key}`}
                onClick={() => void createAnnotation(item.key, '')}
                aria-label={item.label}
              />
            </Tooltip>
          ))}
          <span className="req-reader-selbar-divider" />
          <Tooltip title="选中文字写批注"><Button size="small" type="text" icon={<MessageOutlined />} onClick={() => setComposing(true)} /></Tooltip>
          <Tooltip title="取消"><Button size="small" type="text" icon={<CloseOutlined />} onClick={clearSelection} /></Tooltip>
        </>
      )}
    </div>
  );
}
