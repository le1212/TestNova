/** 原型域共享类型。 */
import type { ReaderSection } from '../../entities/requirement';

export interface PrototypeRow {
  id: number;
  name: string;
  source_type: 'xdpacks' | 'images' | 'link' | 'source';
  link_url: string;
  version_label: string;
  note: string;
  sync_source_path: string;
  sync_status: string;
  synced_at: string;
  sync_error: string;
  /** 监视模式：父级目录 + 关键词，非空时同步自动取关键词命中的最新子目录 */
  sync_parent_path: string;
  sync_keyword: string;
  /** Figma 连接器：非空时同步从 Figma API 重新导出画板 */
  figma_file_key: string;
  figma_node_id: string;
  /** 适用端：原型级权威归属，草稿落库/提取/生成都以它为准 */
  endpoint_id?: number | null;
  endpoint_name?: string | null;
  board_count: number;
  link_count: number;
  updated_at?: string;
}

export interface PrototypeBoard {
  id: number;
  name: string;
  external_guid: string;
  width: number;
  height: number;
}

export interface PrototypeViewerProps {
  projectId: number;
  /** 传入即进入绑定模式：展示并维护该需求文档与画板的绑定关系 */
  requirement?: { id: number; sections?: ReaderSection[] } | null;
  /** 绑定/版本等数据变化后的回调（父页面刷新计数用） */
  onChanged?: () => void;
  /** 画布区高度；不传则撑满父容器 */
  height?: number | string;
  /** 初始选中的原型：从卡片「查看画板」进入时必须定位到所点原型，而不是列表第一条 */
  initialPrototypeId?: number | null;
}
