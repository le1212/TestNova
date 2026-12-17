/** 变更回归：GitLab 推送历史 → 回归候选评审 → 生成回归轮次，复用现有执行/缺陷链路。 */
import { useEffect, useMemo, useRef, useState, type Key } from 'react';
import { App as AntApp, Form } from 'antd';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { buildModuleTree } from '../../../shared/api/client';
import { can, isSystemAdmin } from '../../../shared/lib/permissions';
import { useStore } from '../../../entities/session';
import { createGitlabPointPath, deleteGitlabPointPath, getBatchAutomation, listCoreBaselineCases, listGitlabBatches, listGitlabConnections, listGitlabPointPaths, listGitlabPushes, listGitlabRepos, listGitlabRules, listGitlabSyncRuns, readGitlabOverview, readGitlabProjectSettings, readGitlabSettings, runBatchAutomation } from '../../../entities/gitlab';
import { listAllRequirementPoints } from '../../../entities/requirement';
import { listProjectDimensions, listProjectModules } from '../../../entities/project';
import { listVersions } from '../../../entities/version';
import { usePolling } from '../../../shared/lib/usePolling';




import { EMPTY_FILTERS, type PushFilters } from './regressionShared';

export function useRegressionData() {
  const { project, user } = useStore();
  const { message, modal } = AntApp.useApp();
  const navigate = useNavigate();
  const isAdmin = isSystemAdmin(user);
  const canWrite = can(user, project, 'regression.write');
  const [tab, setTab] = useState('pushes');
  const [refreshTick, setRefreshTick] = useState(0);

  const [repos, setRepos] = useState<any[]>([]);
  const [connections, setConnections] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]);
  const [modules, setModules] = useState<any[]>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [endpoints, setEndpoints] = useState<Array<{ id: number; name: string }>>([]);
  const [syncSettings, setSyncSettings] = useState<any>(null);
  const [projectSettings, setProjectSettings] = useState<any>(null);
  const [overview, setOverview] = useState<any>({});
  const [syncRuns, setSyncRuns] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [configLoading, setConfigLoading] = useState(false);

  const [pushes, setPushes] = useState<any[]>([]);
  const [pushTotal, setPushTotal] = useState(0);
  const [pushPage, setPushPage] = useState(1);
  const [pushPageSize, setPushPageSize] = useState(20);
  const [pushLoading, setPushLoading] = useState(false);
  const [draftFilters, setDraftFilters] = useState<PushFilters>(EMPTY_FILTERS);
  const [queryFilters, setQueryFilters] = useState<PushFilters>(EMPTY_FILTERS);
  const [selectedPushIds, setSelectedPushIds] = useState<number[]>([]);
  const [bulkAnalyzing, setBulkAnalyzing] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [expandedPushKeys, setExpandedPushKeys] = useState<Key[]>([]);
  const [expandData, setExpandData] = useState<Record<number, { commits: any[]; files: any[] }>>({});
  const expandFetchingRef = useRef(new Set<number>());

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailPushId, setDetailPushId] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [detailTab, setDetailTab] = useState('candidates');
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<number[]>([]);

  const [batchOpen, setBatchOpen] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [batchPushIds, setBatchPushIds] = useState<number[]>([]);
  const [batchCaseIds, setBatchCaseIds] = useState<number[]>([]);
  const [batchForm] = Form.useForm();

  const [crossOpen, setCrossOpen] = useState(false);
  const [crossLoading, setCrossLoading] = useState(false);
  const [crossSubmitting, setCrossSubmitting] = useState(false);
  const [crossCandidates, setCrossCandidates] = useState<any[]>([]);
  const [crossSelectedIds, setCrossSelectedIds] = useState<number[]>([]);
  const [crossForm] = Form.useForm();

  const [coreOpen, setCoreOpen] = useState(false);
  const [coreSubmitting, setCoreSubmitting] = useState(false);
  const [coreCount, setCoreCount] = useState<number | null>(null);
  const [coreForm] = Form.useForm();

  const [governorOpen, setGovernorOpen] = useState(false);
  const [mappingModal, setMappingModal] = useState(false);
  const [mappingForm] = Form.useForm();
  const [mappings, setMappings] = useState<any[]>([]);
  const [mappingSaving, setMappingSaving] = useState(false);
  const [batchAutomation, setBatchAutomation] = useState<any>(null);
  const [batchAutomationLoading, setBatchAutomationLoading] = useState(false);
  const [batchAutomationLaunching, setBatchAutomationLaunching] = useState(false);
  const coreLimit = Form.useWatch('limit', coreForm);

  const [batchDetailOpen, setBatchDetailOpen] = useState(false);
  const [batchDetail, setBatchDetail] = useState<any>(null);
  const [batchDetailLoading, setBatchDetailLoading] = useState(false);

  const [connectionModal, setConnectionModal] = useState<{ open: boolean; record?: any }>({ open: false });
  const [connectionForm] = Form.useForm();
  const [repoModal, setRepoModal] = useState<{ open: boolean; record?: any }>({ open: false });
  const [repoForm] = Form.useForm();
  const [ruleModal, setRuleModal] = useState<{ open: boolean; record?: any }>({ open: false });
  const [ruleForm] = Form.useForm();
  const [syncForm] = Form.useForm();
  const [projectForm] = Form.useForm();

  const [polling, setPolling] = useState(false);
  const pollTicksRef = useRef(0);
  const moduleTree = useMemo(() => buildModuleTree(modules), [modules]);
  const moduleNameById = useMemo(() => new Map(modules.map((item) => [Number(item.id), item.name])), [modules]);

  const loadWebhookSecretsRef = useRef<any>(() => {});
  const loadOverview = async () => {
    if (!project) return;
    const { data } = await readGitlabOverview(project.id);
    setOverview(data || {});
  };

  const loadRepos = async () => {
    if (!project) return;
    const { data } = await listGitlabRepos(project.id);
    setRepos(data || []);
  };

  const loadConnections = async () => {
    if (!project || !isAdmin) return;
    try {
      const { data } = await listGitlabConnections();
      setConnections(data || []);
    } catch {
      setConnections([]);
    }
  };

  const loadRules = async () => {
    if (!project) return;
    const { data } = await listGitlabRules(project.id);
    setRules(data || []);
  };

  const loadModules = async () => {
    if (!project) return;
    const { data } = await listProjectModules(project.id);
    setModules(data || []);
  };

  const [points, setPoints] = useState<any[]>([]);
  const loadPoints = async () => {
    if (!project) return;
    const { data } = await listAllRequirementPoints(project.id);
    setPoints(data || []);
  };
  const pointTree = useMemo(() => {
    const byDoc = new Map<number, { title: string; value: number; key: number; children: any[] }>();
    for (const point of points) {
      const docId = Number(point.requirement_id);
      if (!byDoc.has(docId)) byDoc.set(docId, { title: point.requirement_name || `需求 #${docId}`, value: docId, key: docId, children: [] });
      byDoc.get(docId)!.children.push({ title: point.title, value: point.id, key: point.id });
    }
    return [...byDoc.values()];
  }, [points]);

  const loadVersions = async () => {
    if (!project) return;
    const { data } = await listVersions(project.id);
    setVersions(data || []);
  };

  const loadEndpoints = async () => {
    if (!project) return;
    const { data } = await listProjectDimensions(project.id);
    setEndpoints(data?.endpoints || []);
  };

  const loadMappings = async () => {
    if (!project) return;
    const { data } = await listGitlabPointPaths(project.id);
    setMappings(data || []);
  };

  const loadBatchAutomation = async (batchId: number) => {
    setBatchAutomationLoading(true);
    try {
      const { data } = await getBatchAutomation(batchId);
      setBatchAutomation(data);
    } catch {
      setBatchAutomation(null);
    } finally {
      setBatchAutomationLoading(false);
    }
  };

  const launchBatchAutomation = async (batchId: number) => {
    setBatchAutomationLaunching(true);
    try {
      const { data } = await runBatchAutomation(batchId);
      message.success(`已触发 ${data.scenario_count} 个自动化场景，运行 #${data.run_id}`);
      setBatchAutomation(null);
      await loadBatches();
    } catch {
      // 全局拦截器已提示
    } finally {
      setBatchAutomationLaunching(false);
    }
  };

  const openMappingModal = () => {
    mappingForm.resetFields();
    mappingForm.setFieldsValue({ repository_id: undefined, path_glob: '', keyword: '', note: '' });
    setMappingModal(true);
  };

  const saveMapping = async () => {
    let values: any;
    try {
      values = await mappingForm.validateFields();
    } catch {
      return;
    }
    setMappingSaving(true);
    try {
      await createGitlabPointPath({ project_id: project?.id, ...values });
      message.success('映射已保存，下次 AI 分析生效');
      setMappingModal(false);
      void loadMappings();
    } catch {
      // 全局拦截器已提示
    } finally {
      setMappingSaving(false);
    }
  };

  const removeMapping = async (row: any) => {
    try {
      await deleteGitlabPointPath(row.id);
      message.success('映射已删除');
      void loadMappings();
    } catch {
      // 全局拦截器已提示
    }
  };

  const loadSyncSettings = async () => {
    if (!isAdmin) return;
    try {
      const { data } = await readGitlabSettings();
      setSyncSettings(data);
    } catch {
      setSyncSettings(null);
    }
  };

  const loadProjectSettings = async () => {
    if (!project) return;
    const { data } = await readGitlabProjectSettings(project.id);
    setProjectSettings(data);
  };

  const loadSyncRuns = async () => {
    if (!project) return;
    const { data } = await listGitlabSyncRuns(project.id);
    setSyncRuns(data || []);
  };

  const loadBatches = async () => {
    if (!project) return;
    const { data } = await listGitlabBatches(project.id);
    setBatches(data || []);
  };

  const reloadConfig = async () => {
    if (!project) return;
    setConfigLoading(true);
    try {
      await Promise.all([loadRepos(), loadConnections(), loadRules(), loadModules(), loadVersions(), loadEndpoints(), loadSyncSettings(), loadProjectSettings(), loadSyncRuns(), loadBatches(), loadOverview(), loadMappings(), loadPoints()]);
      void loadWebhookSecretsRef.current();
    } catch {
      // 全局请求拦截器已提示；保留上一次成功数据，避免整页被单次失败清空
    } finally {
      setConfigLoading(false);
    }
  };

  useEffect(() => {
    if (!project) return;
    setDraftFilters(EMPTY_FILTERS);
    setQueryFilters(EMPTY_FILTERS);
    setPushPage(1);
    setSelectedPushIds([]);
    setExpandedPushKeys([]);
    setExpandData({});
    expandFetchingRef.current.clear();
    void reloadConfig();
    setPolling(false);
    pollTicksRef.current = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, isAdmin]);

  useEffect(() => {
    if (syncSettings) syncForm.setFieldsValue(syncSettings);
  }, [syncSettings, syncForm]);

  useEffect(() => {
    if (projectSettings) projectForm.setFieldsValue(projectSettings);
  }, [projectSettings, projectForm]);

  // 核心回归批次：打开弹窗或调整上限时实时统计将纳入的用例数
  useEffect(() => {
    if (!coreOpen || !project) return;
    let alive = true;
    setCoreCount(null);
    void listCoreBaselineCases(project.id, coreLimit || 100)
      .then(({ data }) => { if (alive) setCoreCount(Number(data.total || 0)); })
      .catch(() => { if (alive) setCoreCount(null); });
    return () => { alive = false; };
  }, [coreOpen, coreLimit, project?.id]);

  useEffect(() => {
    if (!project) return;
    let alive = true;
    setPushLoading(true);
    const params: any = {
      project_id: project.id,
      page: pushPage,
      page_size: pushPageSize,
    };
    if (queryFilters.repository_id) params.repository_id = queryFilters.repository_id;
    if (queryFilters.author.trim()) params.author = queryFilters.author.trim();
    if (queryFilters.branch.trim()) params.branch = queryFilters.branch.trim();
    if (queryFilters.keyword.trim()) params.q = queryFilters.keyword.trim();
    if (queryFilters.has_pending) params.has_pending = 1;
    if (queryFilters.range?.[0]) params.from = queryFilters.range[0].startOf('day').toISOString();
    if (queryFilters.range?.[1]) params.to = queryFilters.range[1].endOf('day').toISOString();
    listGitlabPushes(params)
      .then(({ data }) => {
        if (!alive) return;
        setPushes(data.rows || []);
        setPushTotal(Number(data.total || 0));
      })
      .catch(() => {
        if (alive) {
          setPushes([]);
          setPushTotal(0);
        }
      })
      .finally(() => {
        if (alive) setPushLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, pushPage, pushPageSize, queryFilters, refreshTick]);

  const pollGitlabRepos = async () => {
    if (!project) { setPolling(false); return; }
    pollTicksRef.current += 1;
    try {
      const { data } = await listGitlabRepos(project.id);
      setRepos(data || []);
      await Promise.all([loadOverview(), loadSyncRuns()]);
      if (!(data || []).some((repo: any) => repo.syncing) || pollTicksRef.current >= 30) {
        setPolling(false);
        setRefreshTick((value) => value + 1);
      }
    } catch {
      setPolling(false);
    }
  };

  const startPolling = () => {
    if (!project || polling) return;
    pollTicksRef.current = 0;
    setPolling(true);
  };

  usePolling(() => { void pollGitlabRepos(); }, 4000, polling);


  return {
    tab, setTab, refreshTick, setRefreshTick, repos, setRepos, connections, setConnections, rules, setRules, modules, setModules, versions, setVersions, endpoints, setEndpoints, syncSettings, setSyncSettings, projectSettings, setProjectSettings, overview, setOverview, syncRuns, setSyncRuns, batches, setBatches, configLoading, setConfigLoading, pushes, setPushes, pushTotal, setPushTotal, pushPage, setPushPage, pushPageSize, setPushPageSize, pushLoading, setPushLoading, draftFilters, setDraftFilters, queryFilters, setQueryFilters, selectedPushIds, setSelectedPushIds, bulkAnalyzing, setBulkAnalyzing, reanalyzing, setReanalyzing, expandedPushKeys, setExpandedPushKeys, expandData, setExpandData, detailOpen, setDetailOpen, detailPushId, setDetailPushId, detailLoading, setDetailLoading, detailError, setDetailError, detail, setDetail, detailTab, setDetailTab, selectedCandidateIds, setSelectedCandidateIds, batchOpen, setBatchOpen, batchSubmitting, setBatchSubmitting, batchPushIds, setBatchPushIds, batchCaseIds, setBatchCaseIds, crossOpen, setCrossOpen, crossLoading, setCrossLoading, crossSubmitting, setCrossSubmitting, crossCandidates, setCrossCandidates, crossSelectedIds, setCrossSelectedIds, coreOpen, setCoreOpen, coreSubmitting, setCoreSubmitting, coreCount, setCoreCount, governorOpen, setGovernorOpen, mappingModal, setMappingModal, mappings, setMappings, mappingSaving, setMappingSaving, batchAutomation, setBatchAutomation, batchAutomationLoading, setBatchAutomationLoading, batchAutomationLaunching, setBatchAutomationLaunching, batchDetailOpen, setBatchDetailOpen, batchDetail, setBatchDetail, batchDetailLoading, setBatchDetailLoading, connectionModal, setConnectionModal, repoModal, setRepoModal, ruleModal, setRuleModal, polling, setPolling, points, setPoints, batchForm, crossForm, coreForm, mappingForm, connectionForm, repoForm, ruleForm, syncForm, projectForm, expandFetchingRef, coreLimit, pollTicksRef, moduleTree, moduleNameById, loadOverview, loadRepos, loadConnections, loadRules, loadModules, loadPoints, pointTree, loadVersions, loadEndpoints, loadMappings, loadBatchAutomation, launchBatchAutomation, openMappingModal, saveMapping, removeMapping, loadSyncSettings, loadProjectSettings, loadSyncRuns, loadBatches, reloadConfig, pollGitlabRepos, startPolling,
    project, user, message, modal, navigate, isAdmin, canWrite, loadWebhookSecretsRef,
  };
}
