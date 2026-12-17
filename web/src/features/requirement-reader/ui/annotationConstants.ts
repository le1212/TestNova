/** 需求阅读器批注颜色与悬浮条尺寸。 */
import type { AnnotationColor } from '../../../entities/requirement';

export const ANNOTATION_COLORS: Array<{ key: AnnotationColor; label: string }> = [
  { key: 'yellow', label: '重点' },
  { key: 'green', label: '已理解' },
  { key: 'blue', label: '待确认' },
  { key: 'pink', label: '有风险' },
];

/**
 * 悬浮工具条的两套尺寸，用于把气泡收在视口内并落在选区上方（须与 .req-reader-selbar 的样式一致）：
 * 单行划重点条由内容定宽，实测约 237×35；写批注是两段式卡片（320 宽），两者不能共用一组数字。
 */
export const SELBAR_BOX = {
  bar: { width: 240, height: 36 },
  composer: { width: 320, height: 112 },
};
