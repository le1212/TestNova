/** Mock 规则匹配源/操作符/响应体类型选项（场景弹窗与规则编辑器共用）。 */
export const OPERATOR_OPTIONS = [
  { value: 'equals', label: '等于' },
  { value: 'not_equals', label: '不等于' },
  { value: 'contains', label: '包含' },
  { value: 'exists', label: '存在' },
  { value: 'gt', label: '大于' },
  { value: 'lt', label: '小于' },
];

export const SOURCE_OPTIONS = [
  { value: 'query', label: '查询参数' },
  { value: 'body', label: '请求体' },
  { value: 'header', label: '请求头' },
];

export const BODY_TYPE_OPTIONS = [
  { value: 'json', label: 'JSON' },
  { value: 'text', label: '纯文本' },
  { value: 'xml', label: 'XML' },
  { value: 'html', label: 'HTML' },
];
