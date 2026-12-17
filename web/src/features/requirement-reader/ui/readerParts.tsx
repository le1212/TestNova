/** 需求阅读器展示部件（目录行/正文/原型条/批注图片）。 */
import { memo, type ReactNode } from 'react';
import { Image } from 'antd';
import { CloseOutlined, LoadingOutlined, PictureOutlined } from '@ant-design/icons';
import { renderMarkdownLite } from '../../../entities/requirement';
import type { ReaderProtoLink } from '../api/reader';
import { attachmentThumbUrl, attachmentUrl } from '../../../entities/defect';

export type SectionState = 'unmapped' | 'uncovered' | 'partial' | 'covered';

/** 留言文本里的 @记号 高亮（是否真实成员由服务端校验，这里统一着色）。 */
export function renderMentionText(text: string): ReactNode {
  const parts = String(text || '').split(/(@[\w\u4e00-\u9fa5-]+)/g);
  return parts.map((part, index) => (part.startsWith('@') ? <span key={index} className="req-reader-mention">{part}</span> : part));
}

/** 批注图片缩略条：暂存中的（上传中/失败）与已保存的附件共用一套小缩略图，气泡与面板两处复用。 */
export function AnnotationAttachStrip({ items, onRemove }: { items: Array<any>; onRemove?: (item: any) => void }) {
  if (!items.length) return null;
  return (
    <div className="req-reader-attach-strip">
      {items.map((item) => (
        <span className={`req-reader-attach-thumb${item.status === 'error' ? ' is-error' : ''}`} key={item.uid || item.id} title={item.name}>
          {item.status === 'uploading' ? (
            <LoadingOutlined spin />
          ) : item.status === 'error' ? (
            <CloseOutlined />
          ) : (
            <Image
              src={attachmentThumbUrl(item)}
              alt={item.name}
              width={52}
              height={52}
              style={{ objectFit: 'cover' }}
              preview={{ src: attachmentUrl(item) }}
            />
          )}
          {onRemove && (
            <button type="button" className="req-reader-attach-remove" aria-label={`移除图片 ${item.name}`} onClick={() => onRemove(item)}>
              <CloseOutlined />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

/** Markdown 正文记忆化：Markdown 只在内容变化时解析一次，与滚动/检索等状态解耦。 */
export const SectionBody = memo(function SectionBody({ markdown }: { markdown: string }) {
  return <>{renderMarkdownLite(markdown)}</>;
});

/** 绑定到章节的原型画板（服务端 links 接口的装饰后形态：thumb_url/image_url 已带 token） */

/** 章节内嵌画板缩略条：点击走 antd Image 原生预览（浏览器原生缩放渲染，放大不糊） */
export const ReaderProtoStrip = memo(function ReaderProtoStrip({ links }: { links: ReaderProtoLink[] }) {
  if (!links.length) return null;
  return (
    <div className="req-reader-proto-strip">
      <span className="req-reader-proto-label"><PictureOutlined /> 原型画板 {links.length}</span>
      <Image.PreviewGroup>
        {links.map((link) => (
          <span
            className="req-reader-proto-thumb"
            key={link.id}
            title={`${link.prototype_name} · ${link.board_name}${link.section_title ? ` · ${link.section_title}` : ''}`}
          >
            {link.thumb_url ? (
              <Image
                src={link.thumb_url}
                alt={link.board_name}
                width={72}
                height={48}
                style={{ objectFit: 'cover', borderRadius: 6 }}
                preview={{ src: link.image_url || link.thumb_url }}
              />
            ) : (
              <span className="req-reader-proto-thumb-fallback" aria-hidden="true" />
            )}
          </span>
        ))}
      </Image.PreviewGroup>
    </div>
  );
});

/** 目录行记忆化：滚动时只有当前章节那一行需要重渲染，避免上百行参与 diff。 */
export const TocRow = memo(function TocRow({
  sectionId, title, depth, state, active, hitCount, notesCount, covered, matched, breadcrumb, boardsCount, onJump,
}: {
  sectionId: string;
  title: string;
  depth: number;
  state: SectionState;
  active: boolean;
  hitCount: number;
  notesCount: number;
  covered: number;
  matched: number;
  breadcrumb: string;
  boardsCount: number;
  onJump: (sectionId: string) => void;
}) {
  return (
    <button
      type="button"
      className={`req-reader-toc-item is-${state}${hitCount ? ' has-hit' : ''}${notesCount ? ' has-notes' : ''}${active ? ' is-active' : ''}`}
      style={{ paddingLeft: 10 + Math.min(depth, 3) * 12 }}
      onClick={() => onJump(sectionId)}
      title={breadcrumb ? `${breadcrumb} / ${title}` : title}
    >
      <span className="req-reader-toc-dot" />
      <span className="req-reader-toc-text">
        {breadcrumb && <em className="req-reader-toc-crumb">{breadcrumb} / </em>}
        {title}
      </span>
      {!!notesCount && <span className="req-reader-toc-notes">{notesCount}</span>}
      {!!hitCount && <span className="req-reader-toc-hit">{hitCount}</span>}
      {!!matched && <span className="req-reader-toc-badge">{covered}/{matched}</span>}
      {!!boardsCount && (
        <span className="req-reader-toc-boards" title={`已绑定 ${boardsCount} 个原型画板`}>
          <PictureOutlined />{boardsCount}
        </span>
      )}
    </button>
  );
});
