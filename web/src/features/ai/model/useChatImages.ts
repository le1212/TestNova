/**
 * 聊天图片输入状态机：粘贴 / 拖拽 / 点击选择 → 逐张上传 → 已完成引用随消息发送。
 * 工作台与页面侧边抽屉共用；上传即落库（未发送的临时图片由服务端 24 小时机会式清理）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent } from 'react';
import { deleteChatAttachment, uploadChatImage } from '../api/chatImages';
import {
  CHAT_IMAGE_ACCEPT,
  CHAT_IMAGE_MAX_COUNT,
  CHAT_IMAGE_MAX_MB,
  isImageDrag,
  pickImageFiles,
  preloadChatImage,
} from '../lib/chatImages';
import type { ChatImageRef } from '../lib/chatImages';

export interface PendingChatImage {
  uid: string;
  name: string;
  size: number;
  /** 本地对象地址，上传前后即时可见；移除/清空时释放 */
  previewUrl: string;
  status: 'uploading' | 'done' | 'error';
  progress: number;
  error?: string;
  ref?: ChatImageRef;
}

interface Options {
  projectId?: number;
  max?: number;
  /** 会话进行中禁用（与输入框一致） */
  disabled?: boolean;
  onError?: (message: string) => void;
}

export function useChatImages({ projectId, max = CHAT_IMAGE_MAX_COUNT, disabled = false, onError }: Options) {
  const [images, setImages] = useState<PendingChatImage[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const imagesRef = useRef(images);
  const onErrorRef = useRef(onError);
  const dragDepth = useRef(0);
  imagesRef.current = images;
  onErrorRef.current = onError;

  // 组件卸载时释放本地预览地址，避免内存泄漏
  useEffect(() => () => {
    imagesRef.current.forEach((image) => URL.revokeObjectURL(image.previewUrl));
  }, []);

  // 拖到非投放区域（如页面空白）时阻止浏览器直接打开图片文件
  useEffect(() => {
    const guard = (event: Event) => {
      const transfer = (event as unknown as { dataTransfer?: DataTransfer | null }).dataTransfer;
      if (isImageDrag(transfer)) event.preventDefault();
    };
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    return () => {
      window.removeEventListener('dragover', guard);
      window.removeEventListener('drop', guard);
    };
  }, []);

  const patch = useCallback((uid: string, next: Partial<PendingChatImage>) => {
    setImages((prev) => prev.map((image) => (image.uid === uid ? { ...image, ...next } : image)));
  }, []);

  const addFiles = useCallback((files: File[]) => {
    if (disabled) return;
    const picked = pickImageFiles(files);
    if (!picked.length) {
      onErrorRef.current?.('仅支持 PNG / JPG / WEBP / GIF / BMP 图片');
      return;
    }
    const room = max - imagesRef.current.length;
    if (room <= 0) {
      onErrorRef.current?.(`每条消息最多 ${max} 张图片`);
      return;
    }
    if (picked.length > room) onErrorRef.current?.(`每条消息最多 ${max} 张图片，已忽略多余的 ${picked.length - room} 张`);
    const accepted = picked.slice(0, room);
    const pending: PendingChatImage[] = accepted.map((file) => ({
      uid: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      name: file.name || 'image',
      size: file.size,
      previewUrl: URL.createObjectURL(file),
      status: 'uploading',
      progress: 0,
    }));
    setImages((prev) => [...prev, ...pending]);
    accepted.forEach((file, index) => {
      const item = pending[index];
      if (file.size > CHAT_IMAGE_MAX_MB * 1024 * 1024) {
        patch(item.uid, { status: 'error', error: `超过 ${CHAT_IMAGE_MAX_MB}MB 限制` });
        onErrorRef.current?.(`「${item.name}」超过 ${CHAT_IMAGE_MAX_MB}MB 限制，请压缩后重试`);
        return;
      }
      uploadChatImage(file, projectId, (percent) => patch(item.uid, { progress: percent }))
        .then((ref) => {
          patch(item.uid, { status: 'done', progress: 100, ref });
          preloadChatImage(ref.id);
        })
        .catch((error: any) => {
          patch(item.uid, { status: 'error', error: error?.message || '上传失败' });
          onErrorRef.current?.(error?.message || '图片上传失败');
        });
    });
  }, [disabled, max, patch, projectId]);

  const remove = useCallback((uid: string) => {
    const target = imagesRef.current.find((image) => image.uid === uid);
    if (target) {
      URL.revokeObjectURL(target.previewUrl);
      // 已上传但未随消息发送的图片顺手删除，避免留下无主文件
      if (target.ref?.id) deleteChatAttachment(target.ref.id).catch(() => undefined);
    }
    setImages((prev) => prev.filter((image) => image.uid !== uid));
  }, []);

  /** 发送成功后清空列表：服务端图片已被消息引用，不再删除文件。 */
  const clear = useCallback(() => {
    imagesRef.current.forEach((image) => URL.revokeObjectURL(image.previewUrl));
    setImages([]);
  }, []);

  const openPicker = useCallback(() => {
    if (disabled) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = CHAT_IMAGE_ACCEPT;
    input.multiple = true;
    input.onchange = () => {
      if (input.files?.length) addFiles(Array.from(input.files));
    };
    input.click();
  }, [addFiles, disabled]);

  const handlePaste = useCallback((event: ClipboardEvent<HTMLElement>) => {
    const files = Array.from(event.clipboardData?.items || [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile());
    const picked = pickImageFiles(files);
    if (!picked.length) return;
    event.preventDefault();
    addFiles(picked);
  }, [addFiles]);

  const handleDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    if (disabled || !isImageDrag(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  }, [disabled]);

  const handleDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (disabled || !isImageDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, [disabled]);

  const handleDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    if (!isImageDrag(event.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragActive(false);
  }, []);

  const handleDrop = useCallback((event: DragEvent<HTMLElement>) => {
    dragDepth.current = 0;
    setDragActive(false);
    if (disabled || !isImageDrag(event.dataTransfer)) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length) addFiles(files);
  }, [addFiles, disabled]);

  const readyImages = useMemo(
    () => images.filter((image) => image.status === 'done' && image.ref).map((image) => image.ref!),
    [images]
  );
  const uploading = images.some((image) => image.status === 'uploading');

  return {
    images,
    readyImages,
    uploading,
    dragActive,
    canAddMore: images.length < max,
    addFiles,
    remove,
    clear,
    openPicker,
    handlePaste,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}
