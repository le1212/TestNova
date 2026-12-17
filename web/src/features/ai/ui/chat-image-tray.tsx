/** 聊天图片：待发送缩略图托盘（上传进度/失败态/拖拽浮层）与已发送消息的图片画廊。 */
import { Image, Tooltip } from 'antd';
import { CloseCircleFilled, CloseOutlined, PlusOutlined } from '@ant-design/icons';
import { aiAttachmentUrl } from '../lib/chatImages';
import type { ChatImageRef } from '../lib/chatImages';
import type { PendingChatImage } from '../model/useChatImages';

interface TrayProps {
  images: PendingChatImage[];
  dragActive: boolean;
  disabled?: boolean;
  max: number;
  onRemove: (uid: string) => void;
  onPick: () => void;
}

export function ChatImageTray({ images, dragActive, disabled, max, onRemove, onPick }: TrayProps) {
  if (!images.length && !dragActive) return null;
  return (
    <div className={`chat-image-tray${dragActive ? ' is-drag' : ''}`}>
      {images.map((image) => (
        <div key={image.uid} className={`chat-image-item is-${image.status}`} title={image.error || image.name}>
          <img src={image.previewUrl} alt={image.name} />
          {image.status === 'uploading' && (
            <span className="chat-image-progress" style={{ width: `${Math.max(6, image.progress)}%` }} />
          )}
          {image.status === 'error' && <CloseCircleFilled className="chat-image-error" />}
          <button
            type="button"
            className="chat-image-remove"
            aria-label={`移除图片 ${image.name}`}
            disabled={disabled}
            onClick={() => onRemove(image.uid)}
          >
            <CloseOutlined />
          </button>
        </div>
      ))}
      {!disabled && images.length < max && (
        <Tooltip title="添加图片（也可粘贴或拖入）">
          <button type="button" className="chat-image-add" aria-label="添加图片" onClick={onPick}>
            <PlusOutlined />
          </button>
        </Tooltip>
      )}
      {dragActive && <span className="chat-image-drop-hint">松开以添加图片</span>}
    </div>
  );
}

/** 已发送消息的图片展示：点击可放大预览。 */
export function ChatImageGallery({ images }: { images?: ChatImageRef[] }) {
  if (!images?.length) return null;
  return (
    <Image.PreviewGroup>
      <div className="chat-image-gallery">
        {images.map((image) => (
          <Image
            key={image.id}
            src={aiAttachmentUrl(image.id)}
            alt={image.name || '对话图片'}
            className="chat-image-thumb"
            width={126}
            height={94}
          />
        ))}
      </div>
    </Image.PreviewGroup>
  );
}

export default ChatImageTray;
