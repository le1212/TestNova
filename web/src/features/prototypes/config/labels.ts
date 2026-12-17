/** 原型类型/来源展示文案。 */
import type { PrototypeRow } from '../types';

export const SOURCE_LABEL: Record<PrototypeRow['source_type'], string> = {
  xdpacks: '设计标注包',
  images: '散图',
  link: '在线链接',
  source: '源文件归档',
};
