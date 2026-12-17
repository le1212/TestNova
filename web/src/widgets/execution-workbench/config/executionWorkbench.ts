/** 执行工作台的常量、草稿类型与纯工具函数。 */

export const FORMAL_RESULTS = ['passed', 'failed', 'blocked', 'skipped'] as const;

export type ExecutionDraft = {
  note: string;
  defectUrl: string;
  attachmentTokens: string[];
  images: { stored_name: string; filename: string; token?: string }[];
  defectId?: number;
  defectLabel?: string;
};

export const EMPTY_DRAFT: ExecutionDraft = { note: '', defectUrl: '', attachmentTokens: [], images: [] };

export function getExecutionResult(state?: { result?: string }, record?: { result?: string }) {
  return state?.result || record?.result || 'unexecuted';
}

export function buildAttachmentUrl(storedName: string) {
  return `/api/execution/attachments/${encodeURIComponent(storedName)}?token=${encodeURIComponent(localStorage.getItem('tcm_token') || '')}`;
}

export function authenticatedImageUrl(src?: string) {
  if (!src?.startsWith('/api/execution/attachments/') || src.includes('?')) return src;
  return `${src}?token=${encodeURIComponent(localStorage.getItem('tcm_token') || '')}`;
}

/** 用例的模块完整路径（与列表展示、关键词搜索同一口径）；未挂模块的用例返回空串，筛选里以「未分类」呈现。 */
export function caseModulePath(item: { module1_name?: string | null; module2_name?: string | null; module3_name?: string | null }): string {
  return [item.module1_name, item.module2_name, item.module3_name].filter(Boolean).join(' / ');
}

/** 粘贴截图超过该体积才显示上传进度占位，小文件一闪而过反而干扰。 */
export const NOTE_UPLOAD_PROGRESS_MIN_BYTES = 512 * 1024;

/** 把备注 markdown 拆成纯文本与内嵌图片行（图片在编辑器中以缩略图呈现，不再混入文字）。 */
export function splitNoteImages(note: string): { text: string; images: { stored_name: string; filename: string }[] } {
  const images: { stored_name: string; filename: string }[] = [];
  const seen = new Set<string>();
  const text = String(note || '')
    .split('\n')
    .filter((line) => {
      const matches = [...line.matchAll(/!\[([^\]]*)\]\(\/api\/execution\/attachments\/([^)?]+)[^)]*\)/g)];
      if (!matches.length) return true;
      for (const match of matches) {
        const storedName = decodeURIComponent(match[2]);
        if (seen.has(storedName)) continue;
        seen.add(storedName);
        images.push({ stored_name: storedName, filename: match[1] || '图片' });
      }
      return false;
    })
    .join('\n');
  return { text, images };
}

/** 保存/预览时把文字与图片缩略图拼回 markdown（与执行历史的渲染格式一致）。 */
export function composeNote(draft: Pick<ExecutionDraft, 'note' | 'images'>): string {
  return [draft.note, ...draft.images.map((img) => `![${img.filename}](/api/execution/attachments/${img.stored_name})`)].filter(Boolean).join('\n');
}
