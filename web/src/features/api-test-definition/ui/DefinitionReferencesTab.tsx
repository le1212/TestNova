/** 接口定义详情：引用页签（关联用例 + 自动化场景）。 */
import { Table } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import { AreaError, AreaState, MethodLabel } from './workbenchShared';
import { GROK_EMOTION } from '../../../shared/ui';
import type { ReferenceCase, ReferenceScenario } from './definitionTypes';

export function DefinitionReferencesTab({ references, loading, error, onReload, onOpenAutomation }: {
  references: { cases: ReferenceCase[]; scenarios: ReferenceScenario[] } | null;
  loading: boolean;
  error: string;
  onReload: () => void;
  onOpenAutomation: () => void;
}) {
  return (
    <div className="api-def-scroll">
      {error ? (
        <AreaError text={error} onRetry={onReload} />
      ) : loading ? (
        <AreaState emotion={GROK_EMOTION.thinking} text="正在加载引用…" />
      ) : !references || (!references.cases.length && !references.scenarios.length) ? (
        <AreaState emotion={GROK_EMOTION.happy} text="没有用例或自动化场景引用该定义" />
      ) : (
        <>
          <section className="api-def-block">
            <div className="api-def-block-title">关联用例（{references.cases.length}）</div>
            <Table
              rowKey="id"
              size="small"
              dataSource={references.cases}
              pagination={false}
              columns={[
                { title: '方法', dataIndex: 'method', width: 80, render: (m: string) => <MethodLabel method={m} /> },
                { title: '名称', dataIndex: 'name', ellipsis: true },
                { title: '目录', dataIndex: 'folder', width: 160, ellipsis: true, render: (v: string) => v || '—' },
                { title: '更新时间', dataIndex: 'updated_at', width: 150, render: (v: string) => String(v || '').slice(0, 16).replace('T', ' ') },
              ]}
            />
          </section>
          <section className="api-def-block">
            <div className="api-def-block-title">场景引用（{references.scenarios.length}）</div>
            {references.scenarios.map((scenario) => (
              <div key={scenario.id} className="api-def-ref-scenario" onClick={onOpenAutomation}>
                <ThunderboltOutlined />
                <span className="api-def-ref-name">{scenario.name}</span>
                <span className="api-def-ref-time">{String(scenario.updated_at || '').slice(0, 16).replace('T', ' ')}</span>
                <span className="api-def-ref-hint">前往自动化测试 →</span>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
