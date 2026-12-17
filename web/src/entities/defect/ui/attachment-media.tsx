/** 缺陷附件媒体展示：图片出可预览封面、视频出首帧卡片（点击弹窗播放），其余文件胶囊/卡片；评论内用紧凑规格，详情页附件 tab 用大卡片网格。 */
import { useState } from 'react';
import { Image, Modal, Popconfirm } from 'antd';
import { CloseOutlined, FileOutlined, PaperClipOutlined, PlayCircleFilled } from '@ant-design/icons';

/** 修复历史上传按 latin1 落库的乱码文件名（如 å½å¶.mp4 → 录制.mp4）；已是非 Latin-1 范围的名字原样返回。 */
export function repairMojibakeName(name: string): string {
  const chars = [...String(name || '')];
  if (!chars.length || chars.some((ch) => ch.charCodeAt(0) > 0xff)) return String(name || '');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(chars, (ch) => ch.charCodeAt(0))); } catch { return String(name); }
}

export const attachmentUrl = (file: any) => `/api/execution/attachments/${encodeURIComponent(file.stored_name)}?token=${encodeURIComponent(localStorage.getItem('tcm_token') || '')}`;
/** 缩略图地址（服务端 sharp 生成 webp）；动图/矢量/生成失败由服务端回退原图，点开预览仍看原图。 */
export const attachmentThumbUrl = (file: any) => `/api/execution/attachments/${encodeURIComponent(file.stored_name)}/thumb?token=${encodeURIComponent(localStorage.getItem('tcm_token') || '')}`;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const VIDEO_EXT = /\.(mp4|webm|m4v|ogv|mov)$/i;
const isImageAttachment = (file: any) => String(file.mime || '').startsWith('image/') || IMAGE_EXT.test(file.name || file.stored_name || '');
const isVideoAttachment = (file: any) => String(file.mime || '').startsWith('video/') || VIDEO_EXT.test(file.name || file.stored_name || '');

function formatBytes(size: unknown): string | null {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** 单个附件渲染：variant=comment 为评论内紧凑缩略图，variant=tile 为附件页大卡片（封面 + 名称 + 大小，onDelete 提供时出删除按钮）。 */
export function DefectAttachmentMedia({ file, onPlayVideo, variant = 'comment', onDelete }: { file: any; onPlayVideo: (file: any) => void; variant?: 'comment' | 'tile'; onDelete?: (file: any) => void }) {
  const name = repairMojibakeName(file.name || file.stored_name);
  const size = formatBytes(file.size);
  const meta = <div className="defect-attachment-tile-meta"><span className="defect-attachment-tile-name" title={name}>{name}</span>{size && <span className="defect-attachment-tile-size">{size}</span>}</div>;
  // 历史 MCP 自动备注只写了调用方本地路径、没有 stored_name：降级为文件名，避免请求 /attachments/undefined 显示破图。
  const storedName = String(file?.stored_name || '').trim();
  if (!storedName) {
    return variant === 'tile'
      ? <figure className="defect-attachment-tile"><div className="defect-attachment-missing"><FileOutlined /></div>{meta}</figure>
      : <span className="defect-comment-attachment is-missing" title="附件未上传到服务端，无法预览"><PaperClipOutlined /> {name}</span>;
  }
  if (variant === 'tile') {
    return <figure className="defect-attachment-tile">
      {isVideoAttachment(file) && <button type="button" className="defect-attachment-video" aria-label={`播放视频 ${name}`} title={name} onClick={() => onPlayVideo(file)}>
        <video src={`${attachmentUrl(file)}#t=0.1`} preload="metadata" muted aria-hidden="true" tabIndex={-1} />
        <PlayCircleFilled className="defect-attachment-video-play" />
      </button>}
      {isImageAttachment(file) && <div className="defect-attachment-tile-media">
        <Image src={attachmentThumbUrl(file)} alt={name} loading="lazy" decoding="async" preview={{ src: attachmentUrl(file), mask: '预览' }} />
      </div>}
      {!isVideoAttachment(file) && !isImageAttachment(file) && <a className="defect-attachment-file" href={attachmentUrl(file)} target="_blank" rel="noreferrer" aria-label={`打开文件 ${name}`} title={name}><FileOutlined /></a>}
      {onDelete && <Popconfirm title="删除附件" description="删除后不可恢复，确定删除该附件吗？" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => onDelete(file)}>
        <button type="button" className="defect-attachment-tile-remove" aria-label={`删除附件 ${name}`}><CloseOutlined /></button>
      </Popconfirm>}
      {meta}
    </figure>;
  }
  if (isVideoAttachment(file)) {
    return <div className="defect-comment-media">
      <button type="button" className="defect-comment-video" aria-label={`播放视频 ${name}`} title={name} onClick={() => onPlayVideo(file)}>
        <video src={`${attachmentUrl(file)}#t=0.1`} preload="metadata" muted aria-hidden="true" tabIndex={-1} />
        <PlayCircleFilled className="defect-comment-video-play" />
      </button>
      <span className="defect-comment-media-name" title={name}>{name}</span>
    </div>;
  }
  if (isImageAttachment(file)) {
    return <div className="defect-comment-media">
      <Image className="defect-comment-image" src={attachmentThumbUrl(file)} alt={name} loading="lazy" decoding="async" preview={{ src: attachmentUrl(file), mask: '预览' }} />
      <span className="defect-comment-media-name" title={name}>{name}</span>
    </div>;
  }
  return <a className="defect-comment-attachment" href={attachmentUrl(file)} target="_blank" rel="noreferrer"><PaperClipOutlined /> {name}</a>;
}

/** 附件卡片网格（含视频播放弹窗与空态）：缺陷详情「附件」tab 等批量展示场景使用；onDelete 提供时每个卡片出删除入口。 */
export function DefectAttachmentGallery({ attachments, onDelete }: { attachments: any[]; onDelete?: (file: any) => void }) {
  const [videoPreview, setVideoPreview] = useState<any>(null);
  const items = Array.isArray(attachments) ? attachments : [];
  if (!items.length) return <div className="defect-comment-empty"><PaperClipOutlined /><span>暂无附件</span></div>;
  return <>
    <div className="defect-attachment-gallery">
      {items.map((file, index) => <DefectAttachmentMedia key={file.uid || file.stored_name || index} file={file} onPlayVideo={setVideoPreview} variant="tile" onDelete={onDelete} />)}
    </div>
    <Modal className="defect-video-modal" title={videoPreview ? `视频预览 · ${repairMojibakeName(videoPreview.name || videoPreview.stored_name)}` : '视频预览'} open={!!videoPreview} onCancel={() => setVideoPreview(null)} footer={null} width={1520} centered destroyOnClose>
      {videoPreview && <video className="defect-video-player" src={attachmentUrl(videoPreview)} controls autoPlay playsInline />}
    </Modal>
  </>;
}
