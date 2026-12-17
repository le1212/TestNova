/** 缺陷导入字段映射常量：来源列 → 目标字段（与后端 schema 白名单一致）。 */
import { Tag } from 'antd';

export const FIELD_OPTIONS: { value: string; label: string }[] = [
  { value: 'external_no', label: '缺陷编号（外部溯源键）' },
  { value: 'title', label: '缺陷标题（必填）' },
  { value: 'description', label: '问题描述' },
  { value: 'module', label: '所属模块（支持 一级/二级）' },
  { value: 'severity', label: '严重程度（致命/严重/一般/轻微）' },
  { value: 'priority', label: '优先级（P0-P3）' },
  { value: 'type', label: '缺陷类型' },
  { value: 'status', label: '缺陷状态' },
  { value: 'resolution_type', label: '解决方案' },
  { value: 'steps', label: '重现步骤（兼容禅道分段）' },
  { value: 'expected', label: '预期结果' },
  { value: 'actual', label: '实际结果' },
  { value: 'precondition', label: '前置条件' },
  { value: 'test_data', label: '测试数据' },
  { value: 'remark', label: '备注' },
  { value: 'environment', label: '环境地址' },
  { value: 'os', label: '操作系统' },
  { value: 'browser', label: '浏览器/客户端' },
  { value: 'device', label: '设备' },
  { value: 'build_version', label: '构建版本' },
  { value: 'assignee', label: '当前指派给（按姓名匹配）' },
  { value: 'reporter', label: '由谁创建（按姓名匹配）' },
  { value: 'found_version', label: '影响版本' },
  { value: 'fixed_version', label: '解决版本' },
  { value: 'target_fix_date', label: '计划修复日期' },
  { value: 'labels', label: '标签' },
  { value: '__ignore__', label: '忽略该列' },
];

export const ACTION_TAG: Record<'insert' | 'update' | 'skip' | 'invalid', JSX.Element> = {
  insert: <Tag color="blue">新增</Tag>,
  update: <Tag color="orange">覆盖</Tag>,
  skip: <Tag>跳过</Tag>,
  invalid: <Tag color="red">不导入</Tag>,
};
