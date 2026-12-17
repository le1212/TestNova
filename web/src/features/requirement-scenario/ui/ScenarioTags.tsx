/** 业务场景覆盖标签：E2E 链路覆盖与点级覆盖。 */
import { Tag } from 'antd';
import type { RequirementScenario } from '../../../entities/requirement';

type ScenarioCoverageLike = Pick<
  RequirementScenario,
  'point_covered' | 'linked_count' | 'covered_point_count' | 'e2e_covered' | 'e2e_case_count'
>;

export function ScenarioE2eTag({ scenario, compact = false }: { scenario: ScenarioCoverageLike; compact?: boolean }) {
  if (!scenario.linked_count && !scenario.e2e_covered) {
    return <Tag className="requirements-coverage-tag is-unlinked">未挂需求点</Tag>;
  }
  return (
    <Tag className={`requirements-coverage-tag${scenario.e2e_covered ? ' is-covered' : ' is-uncovered'}`}>
      {scenario.e2e_covered
        ? compact ? 'E2E 已覆盖' : `E2E 已覆盖（${scenario.e2e_case_count} 条）`
        : 'E2E 未覆盖'}
    </Tag>
  );
}

export function ScenarioPointTag({ scenario, compact = false }: { scenario: ScenarioCoverageLike; compact?: boolean }) {
  if (!scenario.linked_count) return null;
  const count = `${scenario.covered_point_count}/${scenario.linked_count}`;
  return (
    <Tag className={`requirements-coverage-tag${scenario.point_covered ? ' is-covered' : ' is-uncovered'}`}>
      {compact ? `点级 ${count}` : `点级用例 ${count} ${scenario.point_covered ? '已覆盖' : '未覆盖'}`}
    </Tag>
  );
}
