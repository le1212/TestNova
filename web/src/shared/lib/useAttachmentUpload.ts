/** 附件上传通用状态机：条目先以 uploading 入列并随进度刷新，可中途取消，结束后转 done/error；供 antd Upload 的受控 fileList 使用。 */
import { useCallback, useRef, useState } from 'react';
import { upload as uploadRequest } from '../api/client';

export interface AttachmentUploadItem {
  uid: string;
  name: string;
  status?: 'uploading' | 'done' | 'error';
  percent?: number;
  stored_name?: string;
  filename?: string;
  size?: number;
  mime?: string;
  /** 部分端点（如批注图片）直接落库并回传记录 id，用于发送时引用与取消时的删除。 */
  id?: number;
  /** 失败条目保留原 File 引用，供「重试」按钮复传（不重选文件）。 */
  rawFile?: File;
}

export function useAttachmentUpload(options?: {
  url?: string;
  onSuccess?: (data: any, file: File) => void;
  onError?: (error: Error) => void;
}) {
  const { url = '/execution/attachments', onSuccess, onError } = options || {};
  const [items, setItems] = useState<AttachmentUploadItem[]>([]);
  const controllers = useRef(new Map<string, AbortController>());

  const patchItem = useCallback((uid: string, changes: Partial<AttachmentUploadItem>) => {
    setItems((list) => list.map((item) => (item.uid === uid ? { ...item, ...changes } : item)));
  }, []);

  const remove = useCallback((uid: string) => {
    controllers.current.get(uid)?.abort();
    controllers.current.delete(uid);
    setItems((list) => list.filter((item) => item.uid !== uid));
  }, []);

  const upload = useCallback((file: File, existingUid?: string) => {
    const uid = existingUid || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    controllers.current.set(uid, controller);
    // 重试复用原条目（保留原位序），新上传追加新条目；rawFile 一并记录供失败后重试复传
    if (existingUid) patchItem(uid, { status: 'uploading', percent: 0 });
    else setItems((list) => [...list, { uid, name: file.name, status: 'uploading', percent: 0, rawFile: file }]);
    return uploadRequest(url, file, undefined, {
      signal: controller.signal,
      onProgress: (percent) => patchItem(uid, { percent }),
    })
      .then((data: any) => {
        const changes: Partial<AttachmentUploadItem> = { status: 'done', percent: 100, ...data };
        if (data?.filename) changes.name = data.filename;
        patchItem(uid, changes);
        onSuccess?.(data, file);
      })
      .catch((error: any) => {
        if (error?.canceled) remove(uid);
        else {
          patchItem(uid, { status: 'error', percent: undefined, rawFile: file });
          onError?.(error);
        }
      })
      .finally(() => controllers.current.delete(uid));
  }, [url, onSuccess, onError, patchItem, remove]);

  const itemsRef = useRef<AttachmentUploadItem[]>([]);
  itemsRef.current = items;

  /** 重试失败的条目：复用原 File 与原 uid，条目不换位。走 ref 读取而非 setState 回调——
      严格模式下 updater 可能双跑，副作用写在里面会重复上传。 */
  const retry = useCallback((uid: string) => {
    const target = itemsRef.current.find((item) => item.uid === uid);
    if (target?.rawFile) void upload(target.rawFile, uid);
  }, [upload]);

  /** 用草稿/服务端数据整体替换列表，并统一补成 done 状态。 */
  const reset = useCallback((next: AttachmentUploadItem[]) => {
    setItems(next.map((item) => ({ status: 'done' as const, ...item })));
  }, []);

  const clear = useCallback(() => setItems([]), []);

  return { items, upload, retry, remove, reset, clear };
}
