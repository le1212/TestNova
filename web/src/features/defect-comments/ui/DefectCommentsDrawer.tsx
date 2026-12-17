/** 缺陷评论侧边抽屉：从详情页 / 队列抽屉顶栏入口打开，支持附件、粘贴图片与拖拽上传；发送后回传详情供父级同步。 */
import { memo, useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Drawer, Input, Modal, Spin, Tooltip, Upload } from 'antd';
import { ArrowUpOutlined, CloseOutlined, LinkOutlined, LoadingOutlined, MessageOutlined, PaperClipOutlined, WarningOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { fetchDefectComments, addDefectComment } from '../api/commentsClient';
import { UserAvatar } from '../../../shared/ui';
import { useAttachmentUpload } from '../../../shared/lib/useAttachmentUpload';
import { enterToSend } from '../../ai';
import { DefectAttachmentMedia, attachmentUrl, repairMojibakeName } from '../../../entities/defect';

interface Props {
  defectId: number;
  defectNo?: string;
  open: boolean;
  onClose: () => void;
  /** 评论发送成功后回传完整缺陷详情，供父级同步评论数等状态。 */
  onUpdated?: (detail: any) => void;
}

/** 单条评论：memo 化，列表更新时不重复解析历史评论的 markdown。 */
const CommentEntry = memo(function CommentEntry({ item, onPlayVideo }: { item: any; onPlayVideo: (file: any) => void }) {
  return (
    <article className="defect-comment-entry">
      <header className="defect-comment-header">
        <UserAvatar name={item.user_name} size={22} />
        <div><b>{item.user_name || '用户'}</b><time>{item.created_at}</time></div>
      </header>
      <div className="defect-comment-content"><ReactMarkdown remarkPlugins={[remarkGfm]}>{item.content || ''}</ReactMarkdown></div>
      {(item.attachments || []).length > 0 && <div className="defect-comment-attachments">{item.attachments.map((file: any, index: number) => <DefectAttachmentMedia key={file.uid || file.stored_name || index} file={file} onPlayVideo={onPlayVideo} />)}</div>}
    </article>
  );
});

export default function DefectCommentsDrawer({ defectId, defectNo, open, onClose, onUpdated }: Props) {
  const { message } = AntApp.useApp();
  const [comments, setComments] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [videoPreview, setVideoPreview] = useState<any>(null);
  // 滑入动画结束才挂载评论列表：markdown 解析、图片、视频首帧不再与开抽屉动画抢主线程
  const [ready, setReady] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 钉底状态：距底 ≤96px 视为钉住；内容变化时跟随贴底，用户上滚读历史即解除
  const pinnedRef = useRef(true);
  const { items: attachments, upload: uploadCommentFile, remove: removeCommentAttachment, clear: clearCommentAttachments } = useAttachmentUpload({ onError: (error) => message.error(error?.message || '评论附件上传失败') });

  useEffect(() => {
    if (!open || !defectId) return;
    setLoading(true);
    fetchDefectComments(defectId)
      .then((data) => setComments(data || []))
      .catch(() => message.error('评论加载失败'))
      .finally(() => setLoading(false));
  }, [open, defectId]);

  // 打开时贴底；此后媒体加载等任何内容撑动，只要用户仍钉在底部就跟随贴底（图片懒加载不再把视口甩到半条评论）
  useEffect(() => {
    if (!open) return;
    pinnedRef.current = true;
    const el = scrollRef.current;
    if (!el) return;
    const stick = () => { el.scrollTop = el.scrollHeight; };
    stick();
    const observer = new ResizeObserver(() => { if (pinnedRef.current) stick(); });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    const onScroll = () => { pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 96; };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', onScroll); };
  }, [open]);

  // 评论加载完成或新评论上屏后，强制回到底部最新一条
  useEffect(() => {
    if (!open || loading || !comments.length) return;
    pinnedRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [open, loading, comments]);

  const send = async () => {
    if (sending || (!content.trim() && !attachments.length)) return;
    if (attachments.some((item) => item.status === 'uploading')) { message.warning('附件仍在上传中，请等待完成或先取消'); return; }
    setSending(true);
    try {
      const data = await addDefectComment(defectId, { content: content.trim(), attachments: attachments.filter((item) => item.stored_name).map(({ uid, name, stored_name, size, mime }) => ({ uid, name, stored_name, size, mime })) });
      setComments(data?.comments || []); setContent(''); clearCommentAttachments(); onUpdated?.(data); message.success('评论已发送');
    } catch { message.error('评论发送失败'); } finally { setSending(false); }
  };

  return <Drawer
    className="defect-comments-drawer"
    title={defectNo ? `评论 · ${defectNo}` : '评论'}
    width={440}
    open={open}
    onClose={onClose}
    destroyOnHidden
    afterOpenChange={(opened) => setReady(opened)}
    styles={{ body: { display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column', padding: 0 } }}
  >
    <div
      className="defect-comments-drawer-main"
      onDragOver={(event) => { if (![...event.dataTransfer.types].includes('Files')) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragging(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(event) => { setDragging(false); if (!event.dataTransfer.files.length) return; event.preventDefault(); [...event.dataTransfer.files].forEach((file) => void uploadCommentFile(file)); }}
    >
      <div className="defect-comments-drawer-scroll" ref={scrollRef}>
        <div className="defect-comments-list">
          {(!ready || loading) ? <div className="defect-comments-drawer-loading"><Spin /></div> : comments.length ? comments.map((item) => (
            <CommentEntry key={item.id} item={item} onPlayVideo={setVideoPreview} />
          )) : <div className="defect-comment-empty"><MessageOutlined /><span>暂无评论</span></div>}
        </div>
      </div>
      <div className={`defect-comment-composer${dragging ? ' is-dragover' : ''}`}>
        {attachments.length > 0 && <div className="defect-comment-staging">
          {attachments.map((item) => (
            <span className={`defect-comment-staging-item is-${item.status || 'done'}`} key={item.uid}>
              {item.status === 'uploading' ? <LoadingOutlined spin /> : item.status === 'error' ? <WarningOutlined /> : <PaperClipOutlined />}
              <span className="defect-comment-staging-name" title={repairMojibakeName(item.name)}>{repairMojibakeName(item.name)}</span>
              {item.status === 'uploading' && <em>{Math.round(item.percent || 0)}%</em>}
              <button type="button" aria-label={`移除附件 ${item.name}`} onClick={() => removeCommentAttachment(item.uid)}><CloseOutlined /></button>
            </span>
          ))}
        </div>}
        <Input.TextArea
          value={content}
          onChange={(event) => setContent(event.target.value)}
          onPaste={(event) => { const images = [...event.clipboardData.items].filter((item) => item.kind === 'file' && item.type.startsWith('image/')).map((item) => item.getAsFile()).filter((file): file is File => !!file); if (!images.length) return; event.preventDefault(); images.forEach((file) => void uploadCommentFile(file)); }}
          onKeyDown={enterToSend(() => void send())}
          autoSize={{ minRows: 2, maxRows: 6 }}
          placeholder="补充处理意见或验证信息，支持直接粘贴图片"
        />
        <div className="defect-comment-actions">
          <Upload className="defect-comment-upload" showUploadList={false} customRequest={({ file }) => void uploadCommentFile(file as File)} multiple>
            <Button type="text" size="small" icon={<LinkOutlined />}>添加附件</Button>
          </Upload>
          <span className="defect-comment-hint">Enter 发送，Shift+Enter 换行</span>
          <Tooltip title="发送评论">
            <Button type="primary" className="chat-input-send" icon={<ArrowUpOutlined />} aria-label="发送评论" loading={sending} disabled={!content.trim() && !attachments.length} onClick={() => void send()} />
          </Tooltip>
        </div>
      </div>
    </div>
    <Modal className="defect-video-modal" title={videoPreview ? `视频预览 · ${repairMojibakeName(videoPreview.name || videoPreview.stored_name)}` : '视频预览'} open={!!videoPreview} onCancel={() => setVideoPreview(null)} footer={null} width={1520} centered destroyOnClose>
      {videoPreview && <video className="defect-video-player" src={attachmentUrl(videoPreview)} controls autoPlay playsInline />}
    </Modal>
  </Drawer>;
}
