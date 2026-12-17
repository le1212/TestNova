/** 需求阅读器：顶部标题、检索、字号与视图工具条。 */
import { Button, Input, Segmented, Tooltip } from 'antd';
import {
  ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, MenuFoldOutlined, MenuUnfoldOutlined, SearchOutlined, VerticalAlignTopOutlined,
} from '@ant-design/icons';
import { animateScrollTo } from '../../../shared/lib/scroll';

export function ReaderHeader(props: {
  docName: string;
  sectionCount: number;
  coveredCount: number;
  matchedCount: number;
  unmappedPointCount: number;
  searchRef: any;
  query: string;
  setQuery: (_value: string) => void;
  setHitIndex: (_value: number) => void;
  setHitsOnly: (_updater: (_value: boolean) => boolean) => void;
  debouncedQuery: string;
  totalHits: number;
  hitIndex: number;
  gotoHit: (_step: number) => void;
  hitsOnly: boolean;
  fontSize: 'sm' | 'md' | 'lg';
  setFontSize: (_value: 'sm' | 'md' | 'lg') => void;
  tocOpen: boolean;
  setTocOpen: (_updater: (_value: boolean) => boolean) => void;
  scrollRef: any;
  progressBarRef: any;
  onClose: () => void;
}) {
  const {
    docName, sectionCount, coveredCount, matchedCount, unmappedPointCount, searchRef,
    query, setQuery, setHitIndex, setHitsOnly, debouncedQuery, totalHits, hitIndex, gotoHit,
    hitsOnly, fontSize, setFontSize, tocOpen, setTocOpen, scrollRef, progressBarRef, onClose,
  } = props;

  return (
    <header className="req-reader-head">
      <div className="req-reader-title">
        <b>{docName}</b>
        <span className="req-reader-title-meta">{sectionCount} 个章节 · 覆盖 {coveredCount}/{matchedCount} 个已映射章节</span>
        {!!unmappedPointCount && (
          <Tooltip title="这些需求点的标题在原文中没有对应章节（手动补充的需求点通常如此），可在右侧面板按章节核对">
            <span className="req-reader-title-warn">{unmappedPointCount} 个需求点未映射</span>
          </Tooltip>
        )}
      </div>
      <div className="req-reader-tools">
        <Input
          ref={searchRef}
          className="req-reader-search"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索原文（/ 聚焦）"
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            setHitIndex(0);
            if (!value.trim()) setHitsOnly(() => false);
          }}
          onPressEnter={(event) => gotoHit(event.shiftKey ? -1 : 1)}
        />
        <span className="req-reader-hitcount">{debouncedQuery.trim() ? (totalHits ? `${hitIndex + 1} / ${totalHits} 处` : '无命中') : ''}</span>
        {!!debouncedQuery.trim() && (
          <Button size="small" type={hitsOnly ? 'primary' : 'text'} onClick={() => setHitsOnly((value) => !value)}>只看命中</Button>
        )}
        <Button size="small" icon={<ArrowUpOutlined />} disabled={!totalHits} onClick={() => gotoHit(-1)} aria-label="上一处命中" />
        <Button size="small" icon={<ArrowDownOutlined />} disabled={!totalHits} onClick={() => gotoHit(1)} aria-label="下一处命中" />
        <Segmented
          size="small"
          value={fontSize}
          onChange={(value) => setFontSize(value as 'sm' | 'md' | 'lg')}
          options={[{ label: '小', value: 'sm' }, { label: '中', value: 'md' }, { label: '大', value: 'lg' }]}
        />
        <Tooltip title={tocOpen ? '收起目录' : '展开目录'}>
          <Button size="small" icon={tocOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />} onClick={() => setTocOpen((value) => !value)} aria-label="切换目录" />
        </Tooltip>
        <Button size="small" icon={<VerticalAlignTopOutlined />} onClick={() => { if (scrollRef.current) animateScrollTo(scrollRef.current, 0); }} aria-label="回到顶部" />
        <Button size="small" type="text" icon={<CloseOutlined />} onClick={onClose} aria-label="关闭" />
      </div>
      <div className="req-reader-progress" ref={progressBarRef} />
    </header>
  );
}
