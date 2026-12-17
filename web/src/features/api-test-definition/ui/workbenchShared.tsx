/** 接口定义工作台的小工具与区域空/错态：从 DefinitionWorkbench 拆出，保持主文件可读。 */
import type { ReactNode } from 'react';
import { Button, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { METHOD_COLOR } from '../../../entities/api-test';

export const BODY_TYPE_OPTIONS = ['none', 'json', 'text', 'xml', 'html', 'form', 'multipart'].map((value) => ({ value, label: value }));
export const NAV_COLLAPSE_KEY = 'tcm_api_def_nav_collapsed';

export function prettyJson(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text || '（空）';
  }
}

export function formatBytes(n: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function resultTag(result?: string) {
  if (result === 'passed') return <Tag color="green" style={{ marginRight: 0 }}>通过</Tag>;
  if (result === 'failed') return <Tag color="red" style={{ marginRight: 0 }}>失败</Tag>;
  if (result === 'error') return <Tag color="orange" style={{ marginRight: 0 }}>运行错误</Tag>;
  return <span className="muted">—</span>;
}

export function MethodLabel({ method }: { method: string }) {
  return <span className="api-def-method" style={{ color: METHOD_COLOR[method] }}>{method}</span>;
}

export function AreaState({ emotion, text, extra }: { emotion: string; text: string; extra?: ReactNode }) {
  return (
    <div className="api-empty">
      <GrokBall emotion={emotion} size={64} lite />
      <div>{text}</div>
      {extra}
    </div>
  );
}

export function AreaError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="api-empty">
      <GrokBall emotion={GROK_EMOTION.confused} size={56} lite />
      <div>{text}</div>
      <Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>重试</Button>
    </div>
  );
}
