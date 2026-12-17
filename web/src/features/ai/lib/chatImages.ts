/** AI 对话图片：前端类型、限制常量、上传与展示地址工具（工作台与页面抽屉共用）。 */


export interface ChatImageRef {
  id: number;
  name?: string;
  size?: number;
  mime?: string;
}

export const CHAT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/jpg,image/webp,image/gif,image/bmp';
/** 单条消息最多图片数（与服务端 MAX_IMAGES_PER_MESSAGE 保持一致） */
export const CHAT_IMAGE_MAX_COUNT = 4;
/** 单张图片大小上限（MB），与服务端 multer 限制一致 */
export const CHAT_IMAGE_MAX_MB = 10;

const ALLOWED_IMAGE_TYPE_RE = /^image\/(png|jpe?g|webp|gif|bmp)$/i;
const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** <img> 无法携带 Authorization 头，展示地址带查询参数令牌（与其他附件一致）。 */
export function aiAttachmentUrl(id: number): string {
  const token = localStorage.getItem('tcm_token') || '';
  return `/api/ai/attachments/${id}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

/** 预热浏览器缓存：消息发出后气泡改用服务端地址，避免再等一次网络往返才显示图片。 */
export function preloadChatImage(id: number): void {
  const image = new window.Image();
  image.src = aiAttachmentUrl(id);
}

/** 从剪贴板/拖拽/文件选择列表中筛出可发送的图片（部分来源 type 为空时回退看扩展名）。 */
export function pickImageFiles(list: ArrayLike<File | null | undefined> | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((file): file is File =>
    Boolean(file) && (ALLOWED_IMAGE_TYPE_RE.test(file!.type || '') || (!file!.type && ALLOWED_IMAGE_EXT_RE.test(file!.name || '')))
  );
}

export function isImageDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  return Boolean(dataTransfer?.types && Array.from(dataTransfer.types).includes('Files'));
}

