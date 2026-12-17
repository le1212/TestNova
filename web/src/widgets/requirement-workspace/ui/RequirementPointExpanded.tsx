/** 需求点展开行：把「需求点 → 测试点 → 用例」的追溯链就地展开，取代上下两块表格互相反查。 */
import { Button, Space, Tag } from 'antd';
import { LinkOutlined, LoadingOutlined, RobotOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import type { LinkedCase, PersistedTestPoint, RequirementPoint } from '../../../entities/requirement';

interface RequirementPointExpandedProps {
  point: RequirementPoint;
  loading: boolean;
  testPoints?: PersistedTestPoint[];
  cases?: LinkedCase[];
  onOpenWorkbench: (point: RequirementPoint) => void;
  /** 从用例库挑选已有用例挂接到该需求点 */
  onOpenCasePicker: (point: RequirementPoint) => void;
}

export default function RequirementPointExpanded({
  point,
  loading,
  testPoints,
  cases,
  onOpenWorkbench,
  onOpenCasePicker,
}: RequirementPointExpandedProps) {
  if (loading) {
    return <div className="requirements-expand"><div className="requirements-expand-loading"><LoadingOutlined spin /> 正在加载追溯链…</div></div>;
  }

  const tpRows = testPoints || [];
  const caseRows = cases || [];
  const openWorkbench = () => onOpenWorkbench(point);

  return (
    <div className="requirements-expand">
      <section className="requirements-expand-col">
        <header className="requirements-expand-head">
          <span className="requirements-expand-title">测试点</span>
          <span className="requirements-expand-count">{tpRows.length}</span>
          <Button size="small" type="link" icon={<RobotOutlined />} onClick={openWorkbench}>
            {tpRows.length ? '提取 / 维护' : '提取测试点'}
          </Button>
        </header>
        {tpRows.length ? (
          <ul className="requirements-expand-list">
            {tpRows.map((tp) => (
              <li key={tp.id}>
                {tp.category && <Tag className="requirements-category-tag">{tp.category}</Tag>}
                <span className="requirements-expand-text" title={tp.title}>{tp.title}</span>
                <Tag className={`requirements-source-tag ${tp.source === 'user' ? 'is-user' : 'is-ai'}`}>
                  {tp.source === 'user' ? '用户' : 'AI'}
                </Tag>
              </li>
            ))}
          </ul>
        ) : (
          <p className="requirements-expand-empty">暂无测试点</p>
        )}
      </section>

      <section className="requirements-expand-col">
        <header className="requirements-expand-head">
          <span className="requirements-expand-title">关联用例</span>
          <span className="requirements-expand-count">{caseRows.length}</span>
          {caseRows.length > 0 && <span className="requirements-expand-note">覆盖已闭环</span>}
          <Space size={4}>
            <Button size="small" type="link" icon={<LinkOutlined />} onClick={() => onOpenCasePicker(point)}>从用例库关联</Button>
            <Button size="small" type="link" icon={<RobotOutlined />} onClick={openWorkbench}>生成用例</Button>
          </Space>
        </header>
        {caseRows.length ? (
          <ul className="requirements-expand-list">
            {caseRows.map((item) => (
              <li key={item.id}>
                {item.priority && <Tag className={`requirements-priority-tag requirements-priority-${item.priority.toLowerCase()}`}>{item.priority}</Tag>}
                <Link className="requirements-expand-text is-link" to={`/cases/${item.id}`} target="_blank" rel="noreferrer" title={item.title}>
                  {item.title}
                </Link>
                {item.module_name && <span className="requirements-expand-meta">{item.module_name}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="requirements-expand-empty">用例由测试点生成，先补齐左侧测试点。</p>
        )}
      </section>
    </div>
  );
}
