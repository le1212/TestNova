/** 业务场景工作台：选中场景的步骤链、生成结果与需求点追加。 */
import { Alert, Button, Input, Select, Tag, Tooltip } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, CloseOutlined, DeleteOutlined, EditOutlined, EyeOutlined, PlusOutlined } from '@ant-design/icons';
import { duplicateHint } from '../../../entities/requirement';
import { KIND_META } from '../config/scenarioKinds';
import { ScenarioE2eTag, ScenarioPointTag } from './ScenarioTags';
import type { GeneratedCase, RequirementScenario, ScenarioE2eBatchFailure, ScenarioE2eBatchTask } from '../../../entities/requirement';

export function ScenarioDetailPane(props: {
  selected: RequirementScenario;
  genLoading: boolean;
  batchTask: ScenarioE2eBatchTask | null;
  batchMode: boolean;
  batchFailures: ScenarioE2eBatchFailure[];
  retryFailedBatch: () => void;
  genCases: GeneratedCase[];
  genMode: 'e2e' | 'point';
  genImporting: boolean;
  importGenCases: () => Promise<void> | void;
  genPanelRef: { current: HTMLDivElement | null };
  setPreviewCase: (_value: GeneratedCase | null) => void;
  generateCases: (_scenario: RequirementScenario, _force?: boolean, _mode?: 'e2e' | 'point') => Promise<void> | void;
  openEdit: any;
  deleteScenario: any;
  moveItem: any;
  removeItem: any;
  pendingPointIds: number[];
  setPendingPointIds: (_ids: number[]) => void;
  pointOptions: Array<{ value: number; label: string }>;
  appendPoints: (_ids: number[]) => void;
  freeStep: string;
  setFreeStep: (_value: string) => void;
  appendFreeStep: () => void;
  removeGenCase: (_index: number) => void;
}) {
  const { selected, genLoading, batchTask, batchMode, batchFailures, retryFailedBatch, genCases, genMode, genImporting, importGenCases, genPanelRef, setPreviewCase, generateCases, openEdit, deleteScenario, moveItem, removeItem, pendingPointIds, setPendingPointIds, pointOptions, appendPoints, freeStep, setFreeStep, appendFreeStep, removeGenCase } = props;
  return (
<>              <div className="scenario-detail-toolbar">
                <div className="scenario-detail-head-main">
                  <h4 title={selected.name}>{selected.name}</h4>
                  <div className="scenario-detail-tags">
                    <Tag className="scenario-kind-tag" color={KIND_META[selected.kind].color}>{KIND_META[selected.kind].label}</Tag>
                    <Tooltip title="E2E 覆盖：至少一条用例按场景链从头走到尾，验证跨页数据、状态与接口契约；点级用例不算 E2E 覆盖">
                      <span><ScenarioE2eTag scenario={selected} /></span>
                    </Tooltip>
                    {selected.linked_count > 0 && (
                      <Tooltip title="点级覆盖：场景关联的每个需求点各自至少有一条点级专项用例（E2E 不计入）；同一需求点重复经过只计一次，不代表整条流程被验证">
                        <span><ScenarioPointTag scenario={selected} /></span>
                      </Tooltip>
                    )}
                  </div>
                  {selected.description && (
                    <span className="scenario-detail-hint" title={selected.description}>
                      {selected.description}
                    </span>
                  )}
                </div>
                <div className="scenario-detail-actions">
                  <Button
                    size="small"
                    type="primary"
                    loading={genLoading && genMode === 'e2e'}
                    disabled={genLoading || batchTask?.status === 'running' || !selected.linked_count}
                    onClick={() => generateCases(selected, false, 'e2e')}
                  >
                    生成 E2E 用例
                  </Button>
                  <Tooltip title="按步骤生成点级用例（补点覆盖）">
                    <Button
                      size="small"
                      loading={genLoading && genMode === 'point'}
                      disabled={genLoading || batchTask?.status === 'running' || !selected.linked_count}
                      onClick={() => generateCases(selected, false, 'point')}
                    >
                      点级用例
                    </Button>
                  </Tooltip>
                  <Button size="small" icon={<EditOutlined />} disabled={batchTask?.status === 'running'} onClick={() => openEdit(selected)}>编辑</Button>
                  <Tooltip title="删除场景">
                    <Button size="small" type="text" danger disabled={batchTask?.status === 'running'} icon={<DeleteOutlined />} aria-label="删除场景" onClick={() => deleteScenario(selected)} />
                  </Tooltip>
                </div>
              </div>

              <div className="scenario-detail-body">
                <div className="scenario-chain">
                  {selected.items.length ? (
                    selected.items.map((item, index) => (
                      <div className="scenario-step-row" key={item.id ?? `${index}-${item.label}`}>
                        <span className={`scenario-step-rail${item.requirement_point_id ? '' : ' is-free'}`}>
                          <span className="scenario-step-index">{index + 1}</span>
                        </span>
                        <span className={`scenario-step${item.requirement_point_id ? '' : ' is-free'}`}>
                          <span className="scenario-step-title">{item.point_title || item.label}</span>
                          <span className="scenario-step-meta">
                            {item.requirement_point_id ? (
                              <>
                                {item.point_priority && (
                                  <Tag className={`requirements-priority-tag requirements-priority-${item.point_priority.toLowerCase()}`}>{item.point_priority}</Tag>
                                )}
                                <Tag className={`requirements-coverage-tag${item.case_count ? ' is-covered' : ' is-uncovered'}`}>
                                  {item.case_count ? `已覆盖 ${item.case_count}` : '未覆盖'}
                                </Tag>
                              </>
                            ) : (
                              <Tag className="scenario-free-tag">自由步骤</Tag>
                            )}
                          </span>
                          <span className="scenario-step-actions">
                            <Tooltip title="上移"><Button size="small" type="text" icon={<ArrowLeftOutlined />} aria-label="上移" disabled={index === 0} onClick={() => moveItem(index, -1)} /></Tooltip>
                            <Tooltip title="下移"><Button size="small" type="text" icon={<ArrowRightOutlined />} aria-label="下移" disabled={index === selected.items.length - 1} onClick={() => moveItem(index, 1)} /></Tooltip>
                            <Tooltip title="移除步骤"><Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="移除步骤" onClick={() => removeItem(index)} /></Tooltip>
                          </span>
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="scenario-chain-empty">还没有步骤。从下方选择需求点加入场景，或补充一个自由步骤。</div>
                  )}
                </div>

                {batchMode && batchFailures.length > 0 && (
                  <Alert
                    className="scenario-batch-failures"
                    type="warning"
                    showIcon
                    message={`${batchFailures.length} 个场景生成失败`}
                    description={(
                      <span title={batchFailures.map((failure) => `${failure.scenario_name}：${failure.error}`).join('\n')}>
                        {genCases.length > 0 ? '请先导入或跳过已生成用例；' : ''}
                        {batchFailures.slice(0, 3).map((failure) => `${failure.scenario_name}：${failure.error}`).join('；')}
                        {batchFailures.length > 3 ? ` 等 ${batchFailures.length} 个` : ''}
                      </span>
                    )}
                    action={genCases.length === 0 ? <Button size="small" onClick={retryFailedBatch}>重试失败场景</Button> : undefined}
                  />
                )}

                {genCases.length > 0 && (
                  <div className="scenario-gen-cases" ref={genPanelRef}>
                    <div className="scenario-gen-head">
                      <b>
                        {genMode === 'e2e'
                          ? batchMode ? `已生成 ${genCases.length} 条 E2E 用例` : '已生成 1 条 E2E 用例'
                          : `已生成 ${genCases.length} 条点级用例`}
                      </b>
                      <span>
                        {genMode === 'e2e'
                          ? batchMode
                            ? `覆盖 ${new Set(genCases.map((item) => item.scenario_id).filter(Boolean)).size} 个场景 · 导入后 E2E 覆盖生效`
                            : `覆盖 ${genCases[0]?.scenario_covered_point_count ?? 0}/${genCases[0]?.scenario_point_count ?? 0} 个步骤点 · 导入后 E2E 覆盖生效`
                          : `${genCases.filter((item) => item.requirement_point_id).length} 条将自动关联需求点`}
                      </span>
                      <Button size="small" type="primary" loading={genImporting} onClick={importGenCases}>
                        {batchMode ? `导入 ${genCases.length} 条` : '导入用例库'}
                      </Button>
                    </div>
                    <div className="scenario-gen-list">
                      {genCases.map((item, index) => (
                        <div className="scenario-gen-row" key={index}>
                          {item.case_kind === 'e2e' && (
                            <Tooltip title="整链 E2E 用例：按场景步骤链从头走到尾，导入后计入场景 E2E 覆盖">
                              <Tag color="blue">E2E</Tag>
                            </Tooltip>
                          )}
                          {batchMode && item.scenario_name && (
                            <Tooltip title={`业务场景：${item.scenario_name}`}>
                              <Tag className="scenario-gen-scenario">{item.scenario_name}</Tag>
                            </Tooltip>
                          )}
                          <button
                            type="button"
                            className="scenario-gen-title"
                            title="点击查看用例详情"
                            onClick={() => setPreviewCase(item)}
                          >
                            {item.title}
                          </button>
                          {item.duplicate_of && (
                            <Tooltip title={duplicateHint(item)}>
                              <Tag color="orange">疑似重复</Tag>
                            </Tooltip>
                          )}
                          <Tag className={`requirements-priority-tag requirements-priority-${(item.priority || 'P2').toLowerCase()}`}>{item.priority || 'P2'}</Tag>
                          <Button size="small" type="link" icon={<EyeOutlined />} onClick={() => setPreviewCase(item)}>详情</Button>
                          {item.module_name && (
                            <Tooltip title="AI 从项目模块清单提名，导入时服务端校验归属">
                              <Tag className="scenario-gen-module">{item.module_name}</Tag>
                            </Tooltip>
                          )}
                          {item.endpoint_names && item.endpoint_names.length > 0 && (
                            <Tooltip title="AI 提名的涉及端，导入时服务端校验">
                              <Tag className="scenario-gen-endpoints">{item.endpoint_names.join('/')}</Tag>
                            </Tooltip>
                          )}
                          <Tooltip title="跳过这条，不导入（可重新生成）">
                            <Button size="small" type="text" icon={<CloseOutlined />} aria-label="跳过这条" onClick={() => removeGenCase(index)} />
                          </Tooltip>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="scenario-add-bar">
                <Select
                  mode="multiple"
                  className="scenario-add-points"
                  placeholder="选择需求点加入场景（按选择顺序追加）"
                  value={pendingPointIds}
                  showSearch
                  optionFilterProp="label"
                  onChange={(values) => {
                    const ids = values.map(Number);
                    setPendingPointIds(ids);
                    const existing = new Set(selected.items.map((item) => item.requirement_point_id));
                    const added = ids.filter((id) => !existing.has(id));
                    if (added.length) appendPoints(added);
                    setPendingPointIds([]);
                  }}
                  options={pointOptions}
                />
                <Input
                  className="scenario-add-free"
                  placeholder="或补充一个自由步骤"
                  value={freeStep}
                  onChange={(e) => setFreeStep(e.target.value)}
                  onPressEnter={appendFreeStep}
                  suffix={<Button size="small" type="text" icon={<PlusOutlined />} aria-label="添加自由步骤" onClick={appendFreeStep} />}
                />
              </div></>
  );
}
