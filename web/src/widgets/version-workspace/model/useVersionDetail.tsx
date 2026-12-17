/** 版本工作区：数据加载、筛选、选择与轮次/成员/风险等操作。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { App as AntApp, Input } from 'antd';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../../../entities/session';
import { parseCaseTags } from '../../../entities/case';
import { createExecutionRound, getExecutionRoundSummary, updateExecutionRound } from '../../../entities/execution';
import { copyVersion, createVersionRisk, deleteVersionRisk, getVersionDetail, getVersionDiff, listVersionMembers, listVersionRisks, listVersions, removeVersionCases, setVersionAssignments, setVersionMembers, updateVersionRisk } from '../../../entities/version';
import { listProjectDimensions, listProjectModules } from '../../../entities/project';
import { generateVersionPlanReport } from '../../../entities/stats';
import { importProjectStatus, previewProjectImportStatus } from '../../../entities/import';
import { downloadServerFile } from '../../../shared/api/client';
import { can } from '../../../shared/lib/permissions';
import { errorText } from '../../../shared/lib/errorText';
import { syncNote } from '../../../shared/lib/versionSync';
import { EMPTY_ROUND_FILTER, DEFAULT_EXIT_CRITERIA, parseExitCriteria, matchesCaseKeyword, latestResultOf, recordsByCase, CASE_FIXED_WIDTH, CASE_SELECTION_WIDTH, CASE_TITLE_MIN_WIDTH, type RoundCaseFilter, type RoundQuickScope, type RoundEditState } from './versionDetailShared';

export function useVersionDetail() {

  // 当前版本是本页面所有标签页数据的唯一依据。
  const id = useParams().id || '';
  const location = useLocation();
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();
  const user = useStore((s) => s.user);
  const project = useStore((s) => s.project);
  const canWrite = ['admin', 'member'].includes(user?.role || '');

  const [version, setVersion] = useState<any>(null);
  const [cases, setCases] = useState<any[]>([]);
  const caseTableCardRef = useRef<HTMLDivElement>(null);
  const [caseBodyHeight, setCaseBodyHeight] = useState('calc(100vh - 450px)');
  const [caseTableWidth, setCaseTableWidth] = useState(0);

  // 表体可用高度按「页面可视高度 - 表格顶缘之上内容」动态计算，避免分页下方残留空白或整页滚动。
  useLayoutEffect(() => {
    const update = () => {
      const card = caseTableCardRef.current;
      const page = card?.closest('.version-detail-page') as HTMLElement | null;
      const shell = card?.querySelector('.version-case-table-shell') as HTMLElement | null;
      if (!card || !page || !shell || !shell.offsetParent) return;
      const shellTop = shell.getBoundingClientRect().top - page.getBoundingClientRect().top;
      const next = Math.max(220, Math.floor(page.clientHeight - shellTop - 90));
      setCaseBodyHeight((current) => (current === `${next}px` ? current : `${next}px`));
      // 宽度取表体内容区，已扣除纵向滚动条占位，标题列按它吸收剩余宽度后表格刚好铺满。
      const body = shell.querySelector<HTMLElement>('.ant-table-body');
      const width = body?.clientWidth || shell.clientWidth;
      setCaseTableWidth((current) => (current === width ? current : width));
    };
    update();
    window.addEventListener('resize', update);
    const observer = new ResizeObserver(update);
    if (caseTableCardRef.current) observer.observe(caseTableCardRef.current);
    return () => {
      window.removeEventListener('resize', update);
      observer.disconnect();
    };
  });

  const [rounds, setRounds] = useState<any[]>([]);
  /** 本版本口径：每用例在版本内最近一次执行（跨轮次、跨端），驱动用例集「最近执行」。 */
  const [records, setRecords] = useState<any[]>([]);
  /** 轮次口径：最近一个有执行记录的轮次内每用例结果，驱动「承接上一轮遗留」。 */
  const [roundRecords, setRoundRecords] = useState<any[]>([]);
  // 执行/通过统计的口径轮次（最近有执行记录的轮次），null 表示尚无轮次
  const [statsRound, setStatsRound] = useState<any>(null);
  const statsRoundName = statsRound?.name || '';
  // 快捷范围里的「上一轮」指向哪里必须写明：没有记录时给出提示，避免被当成「版本从未执行」
  const lastRoundHint = !rounds.length
    ? '尚无执行轮次'
    : (roundRecords.length ? `上一轮 = ${statsRoundName}` : '上一轮尚无执行记录');
  const [selected, setSelected] = useState<number[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [diff, setDiff] = useState<any>(null);
  const [roundModal, setRoundModal] = useState(false);
  /** 创建轮次的在途状态：按钮 loading + 单飞，避免重复点击叠加多个并发创建请求。 */
  const [roundSubmitting, setRoundSubmitting] = useState(false);
  const roundSubmitInFlight = useRef(false);
  const [roundName, setRoundName] = useState('');
  const [roundScope, setRoundScope] = useState<number[]>([]);
  const [roundCaseFilter, setRoundCaseFilter] = useState<RoundCaseFilter>(EMPTY_ROUND_FILTER);
  const [roundQuickScope, setRoundQuickScope] = useState<RoundQuickScope>('all');
  /** 创建轮次的范围预置：来自页面勾选或页面筛选，避免「只选了 71 条却冻结全量」。 */
  const [roundPreset, setRoundPreset] = useState<{ ids: number[]; source: 'selection' | 'filter' } | null>(null);
  const [roundPhase, setRoundPhase] = useState<string | undefined>('regression');
  const [roundGoal, setRoundGoal] = useState('');
  const [roundDates, setRoundDates] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [roundEdit, setRoundEdit] = useState<RoundEditState | null>(null);
  const [risks, setRisks] = useState<any[]>([]);
  const [riskModal, setRiskModal] = useState(false);
  const [riskEditing, setRiskEditing] = useState<any | null>(null);
  const [riskForm, setRiskForm] = useState({ title: '', level: 'medium', status: 'open', owner: '', mitigation: '' });
  const [planReportLoading, setPlanReportLoading] = useState(false);
  const [endpointOptions, setEndpointOptions] = useState<Array<{ id: number; name: string }>>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [modules, setModules] = useState<any[]>([]);
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusPreview, setStatusPreview] = useState<any>(null);
  const [importingStatus, setImportingStatus] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [memberCandidates, setMemberCandidates] = useState<any[]>([]);
  const [memberIds, setMemberIds] = useState<number[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignmentUserId, setAssignmentUserId] = useState<number | undefined>();

  // AI 助手抽屉（替代原「AI 筛选用例」弹窗，筛选诉求直接对话完成）
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);

  const [caseQuery, setCaseQuery] = useState({ keyword: '', module: '', priority: '', status: '', latestResult: '', type: '', tag: '' });
  const [caseSort, setCaseSort] = useState('default');
  const [casePage, setCasePage] = useState(1);
  const [casePageSize, setCasePageSize] = useState(20);

  const load = async () => {
    const { data } = await getVersionDetail(id);
    setVersion(data.version);
    setCases(data.cases);
    setRounds(data.rounds);
    // 部署窗口内前端可能先于服务端更新：旧接口没有版本口径字段时退回轮次口径，
    // 避免整表被误判成「未执行」；服务端重启后自然切到版本口径。
    setRecords(data.version_latest_records ?? data.latest_records ?? []);
    setRoundRecords(data.latest_records || []);
    setStatsRound((data.rounds || []).find((round: any) => round.id === data.latest_round_id) || null);
    const { data: versionsData } = await listVersions(data.version.project_id);
    setVersions(versionsData.filter((v: any) => v.id !== data.version.id));
    const { data: mods } = await listProjectModules(data.version.project_id);
    setModules(mods);
    const { data: memberData } = await listVersionMembers(id);
    setMemberCandidates(memberData.candidates || []);
    setMemberIds((memberData.members || []).map((item: any) => item.user_id));
    const { data: riskData } = await listVersionRisks(id);
    setRisks(riskData);
  };

  useEffect(() => { load(); }, [id]);

  /** 打开创建轮次弹窗：范围优先沿用页面勾选，其次沿用页面筛选，都没有才默认全部用例。 */
  const openRoundModal = () => {
    let preset: { ids: number[]; source: 'selection' | 'filter' } | null = null;
    if (selected.length) preset = { ids: selected, source: 'selection' };
    else if (caseFilterActive) preset = { ids: filteredCases.map((row) => row.id), source: 'filter' };
    setRoundPreset(preset?.ids.length ? preset : null);
    setRoundName('');
    setRoundScope([]);
    setRoundCaseFilter(EMPTY_ROUND_FILTER);
    setRoundQuickScope('all');
    setRoundPhase('regression');
    setRoundGoal('');
    setRoundDates(null);
    setRoundModal(true);
  };

  useEffect(() => {
    if (location.state?.openRound && canWrite) {
      openRoundModal();
      window.history.replaceState({}, document.title);
    }
  }, [location.state, canWrite]);

  const recordMap = useMemo(() => recordsByCase(records), [records]);
  const roundRecordMap = useMemo(() => recordsByCase(roundRecords), [roundRecords]);
  const roundNameMap = useMemo(
    () => Object.fromEntries(rounds.map((round) => [round.id, round.name])) as Record<number, string>,
    [rounds]
  );
  const endpointNameMap = useMemo(
    () => Object.fromEntries(endpointOptions.map((endpoint) => [endpoint.id, endpoint.name])) as Record<number, string>,
    [endpointOptions]
  );

  const inVersionCaseIds = useMemo(() => cases.map((row) => row.id), [cases]);

  useEffect(() => {
    // 深链直载时 store 里的项目可能尚未就绪，用版本自身的 project_id 兜底，保证端范围选项可用
    if (!version?.project_id) return;
    listProjectDimensions(version.project_id).then(({ data }) => setEndpointOptions(data?.endpoints || [])).catch(() => {});
  }, [version?.project_id]);

  const onStartRound = async () => {
    // ref 单飞：同一帧内的连续点击拿到的还是旧闭包，state 判断挡不住第二次请求
    if (roundSubmitInFlight.current) return;
    roundSubmitInFlight.current = true;
    setRoundSubmitting(true);
    try {
      // 弹窗里实时预览的筛选结果就是本轮范围：直接按用例 id 冻结，避免服务端重算筛选口径
      const { data } = await createExecutionRound({
        version_id: id,
        name: roundName || undefined,
        scope_endpoints: roundScope,
        case_ids: roundFilteredCases.map((row) => row.id),
        phase_type: roundPhase || undefined,
        goal: roundGoal.trim() || undefined,
        start_at: roundDates?.[0] ? roundDates[0].format('YYYY-MM-DD') : undefined,
        end_at: roundDates?.[1] ? roundDates[1].format('YYYY-MM-DD') : undefined,
      }, { suppressErrorToast: true });
      setRoundModal(false);
      setRoundName('');
      setRoundScope([]);
      setRoundCaseFilter(EMPTY_ROUND_FILTER);
      setRoundQuickScope('all');
      setRoundPreset(null);
      setRoundPhase('regression');
      setRoundGoal('');
      setRoundDates(null);
      message.success(`已创建执行轮次，纳入 ${data.case_count} 条用例`);
      window.open(`/execute/${data.id}`, '_blank');
    } catch (error) {
      // 并发/重复提交：服务端已在事务内判定已有进行中轮次，直接打开该轮次而不是让用户重试
      const response = (error as any)?.response;
      const existingId = Number(response?.data?.id || 0);
      if (response?.status === 409 && existingId) {
        message.warning('该版本已有进行中的执行轮次，已为你打开该轮次');
        setRoundModal(false);
        window.open(`/execute/${existingId}`, '_blank');
        return;
      }
      const timedOut = (error as any)?.code === 'ECONNABORTED'
        || String((error as any)?.message || '').toLowerCase().includes('timeout');
      message.error(timedOut
        // 超时请求可能已在服务端落库：不要提示「失败」，避免用户以为没创建而反复点击
        ? '创建执行轮次超时：请求可能已在服务端完成，请刷新页面确认后再操作'
        : errorText(error, '创建执行轮次失败，请稍后重试'));
    } finally {
      roundSubmitInFlight.current = false;
      setRoundSubmitting(false);
    }
  };

  const openRoundEdit = (round: any) => {
    setRoundEdit({
      id: round.id,
      name: round.name,
      phase: round.phase_type || undefined,
      goal: round.goal || '',
      dates: round.start_at || round.end_at
        ? [round.start_at ? dayjs(round.start_at) : null, round.end_at ? dayjs(round.end_at) : null]
        : null,
      criteria: parseExitCriteria(round.exit_criteria),
    });
  };

  const saveRoundEdit = async () => {
    if (!roundEdit) return;
    try {
      const { criteria } = roundEdit;
      // 与默认闸完全一致时回落为 NULL，保持「未自定义 = 默认准则」的口径
      const isDefault = criteria.min_exec_rate === DEFAULT_EXIT_CRITERIA.min_exec_rate
        && criteria.max_open_p0 === DEFAULT_EXIT_CRITERIA.max_open_p0
        && criteria.max_open_p1 === DEFAULT_EXIT_CRITERIA.max_open_p1;
      await updateExecutionRound(roundEdit.id, {
        phase_type: roundEdit.phase ?? null,
        goal: roundEdit.goal.trim() || null,
        start_at: roundEdit.dates?.[0] ? roundEdit.dates[0].format('YYYY-MM-DD') : null,
        end_at: roundEdit.dates?.[1] ? roundEdit.dates[1].format('YYYY-MM-DD') : null,
        exit_criteria: isDefault ? null : criteria,
      });
      setRoundEdit(null);
      message.success('轮次计划已更新');
      await load();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const closeRound = async (round: any) => {
    try {
      const { data } = await getExecutionRoundSummary(round.id);
      const exit = data.exit || {};
      const gaps: Array<{ key: string; label: string; actual: number; required: number | null }> = exit.gaps || [];
      if (!gaps.length) {
        await updateExecutionRound(round.id, { status: 'closed' });
        message.success('执行轮次已关闭');
        await load();
        return;
      }
      const metrics = exit.metrics || {};
      let exceptionReason = '';
      modal.confirm({
        title: '轮次未达准出准则',
        content: (
          <div>
            <ul style={{ margin: '0 0 8px', paddingLeft: 18 }}>
              {gaps.map((gap) => (
                <li key={gap.key}>
                  {gap.key === 'min_exec_rate'
                    ? `执行率 ${gap.actual}%（要求 ≥ ${gap.required}%）`
                    : `${gap.label} ${gap.actual} 个（要求 ≤ ${gap.required} 个）`}
                </li>
              ))}
            </ul>
            {!!metrics.point_total && metrics.point_executed < metrics.point_total && (
              <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
                需求点执行覆盖 {metrics.point_executed}/{metrics.point_total}（信息项，不阻断）
              </p>
            )}
            <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>填写豁免原因后可强制关闭，豁免会记入审计日志。</p>
            <Input.TextArea rows={3} placeholder="例如：遗留缺陷已确认转入下一版本修复" onChange={(event) => { exceptionReason = event.target.value; }} />
          </div>
        ),
        okText: '豁免并关闭',
        onOk: async () => {
          if (!exceptionReason.trim()) {
            message.error('请填写豁免原因');
            return Promise.reject();
          }
          await updateExecutionRound(round.id, { status: 'closed', exception_reason: exceptionReason.trim() });
          message.success('执行轮次已关闭');
          await load();
        },
      });
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const canManageVersion = Boolean(version && (can(user, project, 'release.write') || version.created_by_user_id === user?.id || (!version.created_by_user_id && [version.owner, version.created_by].includes(user?.display_name || user?.username))));

  const openRiskModal = (risk?: any) => {
    setRiskEditing(risk || null);
    setRiskForm(risk
      ? { title: risk.title || '', level: risk.level || 'medium', status: risk.status || 'open', owner: risk.owner || '', mitigation: risk.mitigation || '' }
      : { title: '', level: 'medium', status: 'open', owner: '', mitigation: '' });
    setRiskModal(true);
  };

  const saveRisk = async () => {
    if (!riskForm.title.trim()) {
      message.error('请填写风险描述');
      return;
    }
    try {
      if (riskEditing) await updateVersionRisk(id, riskEditing.id, riskForm);
      else await createVersionRisk(id, riskForm);
      setRiskModal(false);
      message.success(riskEditing ? '风险已更新' : '风险已登记');
      await load();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const deleteRisk = async (risk: any) => {
    try {
      await deleteVersionRisk(id, risk.id);
      message.success('风险已删除');
      await load();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const exportPlanReport = async () => {
    setPlanReportLoading(true);
    try {
      const { data } = await generateVersionPlanReport(id);
      const blob = await downloadServerFile(data.file);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = data.file;
      link.click();
      URL.revokeObjectURL(url);
      message.success('计划报告已生成');
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setPlanReportLoading(false);
    }
  };

  const saveMembers = async () => {
    const { data } = await setVersionMembers(id, memberIds);
    setMemberIds(data.user_ids || memberIds);
    setMembersOpen(false);
    message.success('协作成员已更新');
    await load();
  };

  const saveAssignments = async () => {
    if (!assignmentUserId || !selected.length) return;
    await setVersionAssignments(id, selected.map((caseId) => ({ case_id: caseId, user_id: assignmentUserId })));
    setAssignOpen(false);
    setSelected([]);
    message.success(`已分配 ${selected.length} 条用例`);
    await load();
  };

  const onRemoveCases = async () => {
    const { data } = await removeVersionCases(id, selected);
    message.success(`已移除 ${selected.length} 条${syncNote(data.sync)}`);
    setSelected([]);
    load();
  };

  const onCopy = async (fromId: number) => {
    const { data } = await copyVersion(id, fromId);
    message.success(`已从历史版本复制 ${data.copied} 条用例${syncNote(data.sync)}`);
    setCopyOpen(false);
    load();
  };

  const onDiff = async (fromId: number) => {
    const { data } = await getVersionDiff(id, fromId);
    setDiff(data);
  };

  const openStatusImport = async () => {
    const { data } = await previewProjectImportStatus(version?.project_id);
    setStatusPreview(data);
    setStatusOpen(true);
  };

  const onImportStatus = async () => {
    setImportingStatus(true);
    try {
      const { data } = await importProjectStatus({
        project_id: version?.project_id,
        version_id: id,
      });
      message.success(`已生成 ${data.inserted} 条执行记录（未识别 ${data.unrecognized} 条）`);
      setStatusOpen(false);
      load();
    } finally {
      setImportingStatus(false);
    }
  };

  const latestRound = rounds[0];
  const runningVersionRound = rounds.find((r: any) => r.status === 'running' && (r.scope_source || 'version') === 'version');
  const runningRound = runningVersionRound || rounds.find((r: any) => r.status === 'running');
  // 进度卡口径 = 最近轮次，取服务端 rounds 的聚合值；与用例集「本版本最近执行」相互独立，避免混淆口径
  const roundExecuted = Number(statsRound?.exec_count ?? 0);
  const roundPassed = Number(statsRound?.pass_count ?? 0);
  const roundCaseTotal = Number(statsRound?.case_count ?? cases.length);
  const roundPassRate = roundExecuted ? Math.round((roundPassed / roundExecuted) * 100) : 0;
  const compactSelectPopup = { popupMatchSelectWidth: false, styles: { popup: { root: { minWidth: 160 } } } };

  const filteredCases = useMemo(() => {
    const keyword = caseQuery.keyword.trim().toLowerCase();
    const rows = cases.filter((row) => {
      const tags = parseCaseTags(row.tags);
      return matchesCaseKeyword(row, keyword)
        && (!caseQuery.module || String(row.module_id) === caseQuery.module)
        && (!caseQuery.priority || row.priority === caseQuery.priority)
        && (!caseQuery.status || row.status === caseQuery.status)
        && (!caseQuery.latestResult || latestResultOf(recordMap, row.id) === caseQuery.latestResult)
        && (!caseQuery.type || row.type === caseQuery.type)
        && (!caseQuery.tag || tags.some((tag) => tag.toLowerCase().includes(caseQuery.tag.toLowerCase())));
    });
    const priorityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
    return rows.sort((a, b) => {
      if (caseSort === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
      if (caseSort === 'priority') return (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9);
      if (caseSort === 'latest') return String(recordMap[b.id]?.executed_at || '').localeCompare(String(recordMap[a.id]?.executed_at || ''));
      return Number(a.id) - Number(b.id);
    });
  }, [cases, caseQuery, caseSort, recordMap]);

  const caseFilterActive = Boolean(
    caseQuery.keyword.trim()
    || caseQuery.module
    || caseQuery.priority
    || caseQuery.status
    || caseQuery.latestResult
    || caseQuery.type
    || caseQuery.tag
  );

  useEffect(() => { setCasePage(1); }, [caseQuery, caseSort]);

  const typeOptions = useMemo(
    () => [...new Set(cases.map((row) => row.type).filter(Boolean))].map((value) => ({ value, label: value })),
    [cases]
  );
  const tagOptions = useMemo(
    () => [...new Set(cases.flatMap((row) => parseCaseTags(row.tags)))].map((value) => ({ value, label: value })),
    [cases]
  );

  // 创建轮次弹窗：模块树勾选（父级级联含子级）+ 属性多选 + 最近执行多选，实时预览纳入条数
  const moduleTreeData = useMemo(() => {
    const byParent = new Map<number, Array<{ id: number; value: string; title: string }>>();
    for (const m of modules) {
      const key = Number(m.parent_id || 0);
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push({ id: Number(m.id), value: String(m.id), title: m.name });
    }
    const build = (parentId: number): any[] =>
      (byParent.get(parentId) || []).map((node) => {
        const children = build(node.id);
        return children.length ? { ...node, children } : node;
      });
    return build(0);
  }, [modules]);

  // 带入范围（页面勾选/筛选）先收口，快捷范围与属性筛选都在它之上叠加
  const roundPresetCases = useMemo(() => {
    if (!roundPreset) return cases;
    const presetIds = new Set(roundPreset.ids.map(Number));
    return cases.filter((row) => presetIds.has(Number(row.id)));
  }, [cases, roundPreset]);

  // 快捷范围只做收窄，计数按带入范围统计，保证选项数字与预览口径一致
  const roundQuickScopeOptions = useMemo(() => {
    let versionUnexecuted = 0;
    let lastRoundUnpassed = 0;
    for (const row of roundPresetCases) {
      if (latestResultOf(recordMap, row.id) === 'unexecuted') versionUnexecuted++;
      if (latestResultOf(roundRecordMap, row.id) !== 'passed') lastRoundUnpassed++;
    }
    return [
      { value: 'all' as RoundQuickScope, label: `全部 ${roundPresetCases.length}` },
      { value: 'version_unexecuted' as RoundQuickScope, label: `本版本未执行 ${versionUnexecuted}` },
      {
        value: 'last_round_unpassed' as RoundQuickScope,
        // 没有上一轮执行记录时不给数字：显示 0 会被误读成「上一轮全部通过」
        label: roundRecords.length ? `上一轮未通过 ${lastRoundUnpassed}` : '上一轮未通过 —',
        disabled: !roundRecords.length,
      },
    ];
  }, [roundPresetCases, recordMap, roundRecordMap, roundRecords.length]);

  // 创建轮次的最终冻结范围 = 带入范围 ∩ 快捷范围 ∩ 弹窗内筛选
  const roundFilteredCases = useMemo(() => {
    const keyword = roundCaseFilter.keyword.trim().toLowerCase();
    return roundPresetCases.filter((row) => {
      if (roundQuickScope === 'version_unexecuted' && latestResultOf(recordMap, row.id) !== 'unexecuted') return false;
      if (roundQuickScope === 'last_round_unpassed' && latestResultOf(roundRecordMap, row.id) === 'passed') return false;
      const tags = parseCaseTags(row.tags);
      return matchesCaseKeyword(row, keyword)
        && (!roundCaseFilter.moduleIds.length || roundCaseFilter.moduleIds.includes(String(row.module_id)))
        && (!roundCaseFilter.priorities.length || roundCaseFilter.priorities.includes(row.priority))
        && (!roundCaseFilter.latestResults.length || roundCaseFilter.latestResults.includes(latestResultOf(recordMap, row.id)))
        && (!roundCaseFilter.types.length || roundCaseFilter.types.includes(row.type))
        && (!roundCaseFilter.tags.length || tags.some((tag) => roundCaseFilter.tags.includes(tag)));
    });
  }, [roundPresetCases, roundCaseFilter, roundQuickScope, recordMap, roundRecordMap]);

  const roundFilterActive = Boolean(
    roundQuickScope !== 'all'
    || roundCaseFilter.keyword.trim()
    || roundCaseFilter.moduleIds.length
    || roundCaseFilter.priorities.length
    || roundCaseFilter.latestResults.length
    || roundCaseFilter.types.length
    || roundCaseFilter.tags.length
  );

  // 标题列吸收剩余宽度；窄屏保底最小宽度并交给横向滚动承接，避免固定列把它挤成 0 宽。
  const caseFixedWidth = CASE_FIXED_WIDTH + (canManageVersion ? CASE_SELECTION_WIDTH : 0);
  const caseTitleWidth = Math.max(CASE_TITLE_MIN_WIDTH, caseTableWidth - caseFixedWidth);


  return {
    message, modal,
    version, setVersion, cases, setCases, caseBodyHeight, setCaseBodyHeight, caseTableWidth, setCaseTableWidth, rounds, setRounds, records, setRecords, roundRecords, setRoundRecords, statsRound, setStatsRound, selected, setSelected, addOpen, setAddOpen, copyOpen, setCopyOpen, diff, setDiff, roundModal, setRoundModal, roundName, setRoundName, roundScope, setRoundScope, roundCaseFilter, setRoundCaseFilter, roundQuickScope, setRoundQuickScope, roundPreset, setRoundPreset, roundPhase, setRoundPhase, roundGoal, setRoundGoal, roundDates, setRoundDates, roundEdit, setRoundEdit, risks, setRisks, riskModal, setRiskModal, riskEditing, setRiskEditing, riskForm, setRiskForm, planReportLoading, setPlanReportLoading, endpointOptions, setEndpointOptions, versions, setVersions, modules, setModules, statusOpen, setStatusOpen, statusPreview, setStatusPreview, importingStatus, setImportingStatus, membersOpen, setMembersOpen, memberCandidates, setMemberCandidates, memberIds, setMemberIds, assignOpen, setAssignOpen, assignmentUserId, setAssignmentUserId, aiDrawerOpen, setAiDrawerOpen, caseQuery, setCaseQuery, caseSort, setCaseSort, casePage, setCasePage, casePageSize, setCasePageSize, id, location, navigate, user, project, canWrite, caseTableCardRef, statsRoundName, lastRoundHint, load, openRoundModal, recordMap, roundRecordMap, roundNameMap, endpointNameMap, inVersionCaseIds, onStartRound, roundSubmitting, openRoundEdit, saveRoundEdit, closeRound, canManageVersion, openRiskModal, saveRisk, deleteRisk, exportPlanReport, saveMembers, saveAssignments, onRemoveCases, onCopy, onDiff, openStatusImport, onImportStatus, latestRound, runningVersionRound, runningRound, roundExecuted, roundPassed, roundCaseTotal, roundPassRate, compactSelectPopup, filteredCases, caseFilterActive, typeOptions, tagOptions, moduleTreeData, roundPresetCases, roundQuickScopeOptions, roundFilteredCases, roundFilterActive, caseFixedWidth, caseTitleWidth,
  };
}
