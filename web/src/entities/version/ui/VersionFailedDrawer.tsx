/** 版本失败用例抽屉（纯展示）。 */
import { Button, Drawer, Empty, Spin } from 'antd';

export interface FailedCaseRow {
  case_id: number;
  title: string;
  module_name?: string | null;
  round_name?: string | null;
  executor?: string | null;
  executed_at?: string | null;
  note?: string | null;
}

interface Props {
  failed: { version: { id: number; name: string } } | null;
  items: FailedCaseRow[];
  loading: boolean;
  onClose: () => void;
}

export function VersionFailedDrawer({ failed, items, loading, onClose }: Props) {
  return (
      <Drawer
        width={480}
        title={failed ? `失败用例 · ${failed.version.name}` : '失败用例'}
        open={Boolean(failed)}
        onClose={onClose}
        footer={items.length ? (
          <Button size="small" onClick={() => failed && window.open(`/records?version_id=${failed.version.id}&result=failed`)}>
            在执行记录中查看
          </Button>
        ) : undefined}
      >
        {loading ? (
          <div style={{ padding: '48px 0', textAlign: 'center' }}><Spin /></div>
        ) : items.length ? (
          <ul className="version-failed-list">
            {items.map((item) => (
              <li key={item.case_id}>
                <div className="version-failed-title">{item.title}</div>
                <div className="version-failed-meta">
                  {[item.module_name, item.round_name, item.executor, item.executed_at?.slice(0, 16)].filter(Boolean).join(' · ')}
                </div>
                {item.note && <div className="version-failed-note">{item.note}</div>}
              </li>
            ))}
          </ul>
        ) : (
          <Empty description="没有失败用例" style={{ padding: '48px 0' }} />
        )}
      </Drawer>
  );
}
