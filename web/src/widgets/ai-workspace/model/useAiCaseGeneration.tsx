/** AI 工作台：测试点提取与用例生成面板。 */
import { useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Tag, Tooltip } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import { duplicateHint } from '../../../entities/requirement';
import { extractRequirementPoints, listProjectDimensions } from '../api/aiPanel';
import { markDuplicateCases } from '../../../entities/requirement';
import { errorText } from '../../../shared/lib/errorText';
import { useNavigate } from 'react-router-dom';
import { cancelGenerationTask, consumeGenerationTask, importGeneratedCases, readCaseGenerationTemplates, readGenerationTask, readGenerationTaskWithPoints, readProjectModules, startPointCaseGeneration } from '../../../entities/requirement';
import type { CaseGenerationTaskView, CasePrecheck } from '../../../entities/requirement';

export function useAiCaseGeneration({ projectId, message, completeRefTodos }: { projectId?: number; message: any; completeRefTodos: (_ref: string) => void }) {
  const navigate = useNavigate();
  const project = projectId ? { id: projectId } : null;
  /* ---------- 提取测试点 / 生成用例 ---------- */
  const [extractOpen, setExtractOpen] = useState(false);
  const [extractInput, setExtractInput] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [points, setPoints] = useState<any[]>([]);
  const [genOpen, setGenOpen] = useState(false);
  const [genPoints, setGenPoints] = useState<any[]>([]);
  const [genLoading, setGenLoading] = useState(false);
  const [genCases, setGenCases] = useState<any[]>([]);
  const [genTaskId, setGenTaskId] = useState<number | null>(null);
  const [genTaskResultId, setGenTaskResultId] = useState<number | null>(null);
  const [genProgress, setGenProgress] = useState<{ done: number; total: number; cases: number } | null>(null);
  const [precheck, setPrecheck] = useState<CasePrecheck | null>(null);
  const [genCount, setGenCount] = useState<number | undefined>();
  const [genStyle, setGenStyle] = useState<'简短' | '详细'>('详细');
  // 用例生成模板（对标 MeterSphere 模板配置）：null = 走系统激活默认
  const [genTemplateId, setGenTemplateId] = useState<string | null>(null);
  const [genTemplates, setGenTemplates] = useState<Array<{ id: string; name: string }>>([]);
  const [genModule, setGenModule] = useState<number | undefined>();
  const [genEndpoints, setGenEndpoints] = useState<number[]>([]);
  const [modules, setModules] = useState<any[]>([]);
  const [endpointOptions, setEndpointOptions] = useState<Array<{ id: number; name: string }>>([]);

  const loadModules = async () => {
    if (project) {
      const { data } = await readProjectModules(project.id);
      setModules(data);
    }
  };

  const loadGenTemplates = async () => {
    try {
      const { data } = await readCaseGenerationTemplates();
      setGenTemplates((data.templates || []).map((t: any) => ({ id: t.id, name: t.name })));
    } catch { /* 模板清单加载失败不影响生成（走默认） */ }
  };

  const loadEndpoints = async () => {
    if (project) {
      const { data } = await listProjectDimensions(project.id);
      setEndpointOptions(data?.endpoints || []);
    }
  };

  useEffect(() => { loadModules(); void loadGenTemplates(); loadEndpoints(); }, [projectId]);

  const runExtract = async () => {
    if (!extractInput.trim()) return;
    setExtracting(true);
    try {
      const { data } = await extractRequirementPoints({ project_id: projectId, input: extractInput });
      setPoints(data.points);
      message.success(`提取到 ${data.points.length} 个测试点`);
    } finally {
      setExtracting(false);
    }
  };

  /** 用例生成后台任务轮询：长清单不再占用单次 HTTP 请求 */
  const genPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const genPollTokenRef = useRef(0);
  const caseTaskHandledRef = useRef<number | null>(null);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  const stopGenPolling = () => {
    genPollTokenRef.current += 1;
    if (genPollTimerRef.current) {
      clearInterval(genPollTimerRef.current);
      genPollTimerRef.current = null;
    }
  };

  const settleGenTask = async (task: CaseGenerationTaskView, silent = false) => {
    stopGenPolling();
    setGenTaskId(null);
    setGenLoading(false);
    if (task.project_id !== projectIdRef.current) {
      message.warning('该生成任务属于其他项目，已忽略');
      return;
    }
    if (task.status === 'succeeded') {
      if (task.consumed) {
        if (!silent) message.info('该生成结果已导入过');
        return;
      }
      setGenTaskResultId(task.id);
      const cases = await markDuplicateCases(projectIdRef.current, task.cases || []);
      // 查重期间可能已切项目：迟到结果不能落到新项目
      if (task.project_id !== projectIdRef.current) return;
      setGenCases(cases);
      if (!silent) message.success(`生成 ${cases.length} 条用例`);
      if (task.failures?.length) message.warning(`${task.failures.length} 批生成失败已跳过：${task.failures[0]}`, 6);
    } else if (task.status === 'failed') {
      message.error(`用例生成失败：${task.error || '未知原因'}`, 6);
    } else if (task.status === 'canceled') {
      message.info('已取消用例生成任务');
    }
  };

  const startGenPolling = (taskId: number) => {
    stopGenPolling();
    const token = genPollTokenRef.current;
    genPollTimerRef.current = setInterval(async () => {
      try {
        const { data } = await readGenerationTask(taskId, true);
        if (genPollTokenRef.current !== token) return;
        setGenProgress(data.progress);
        if (data.status !== 'running') void settleGenTask(data);
      } catch {
        // 单次轮询失败忽略，下一轮再取
      }
    }, 2500);
  };

  const cancelGenTask = async () => {
    if (!genTaskId) return;
    const taskId = genTaskId;
    try {
      await cancelGenerationTask(taskId);
    } catch {
      // 任务可能恰好在取消前完成：回读真实终态并正常展示，不能吞掉已完成结果
      try {
        const { data } = await readGenerationTask(taskId);
        if (data.status !== 'running') {
          await settleGenTask(data);
          return;
        }
      } catch {
        // 回读失败按原逻辑提示
      }
      message.error('取消失败，任务可能已结束');
      return;
    }
    stopGenPolling();
    setGenTaskId(null);
    setGenLoading(false);
    setGenProgress(null);
    message.info('已取消用例生成任务');
  };

  const runGenerate = async (force = false) => {
    if (!genPoints.length) return;
    const requestProjectId = projectId;
    setGenLoading(true);
    try {
      const { data } = await startPointCaseGeneration({
          project_id: requestProjectId,
          points: genPoints,
          count: genCount,
          style: genStyle,
          template_id: genTemplateId ? Number(genTemplateId) : undefined,
          force,
          origin: 'ai_panel',
        });
      // 建任务响应在途时已切项目：迟到响应不能把旧项目任务挂到新项目界面
      if (projectIdRef.current !== requestProjectId) return;
      // 服务端预检命中：目标需求点已有关联用例，弹窗让用户在「使用已有 / 仍要生成」间拍板
      if (data.precheck) {
        setPrecheck(data.precheck);
        setGenLoading(false);
        return;
      }
      if (!data.task_id) throw new Error('任务创建失败');
      // 保留旧草稿与旧任务 id：新任务失败/取消时旧结果仍可导入且能正确 consume
      setGenTaskId(data.task_id);
      setGenProgress({ done: 0, total: 0, cases: 0 });
      startGenPolling(data.task_id);
    } catch (caughtError: unknown) {
      setGenLoading(false);
      message.error(errorText(caughtError, '创建用例生成任务失败，请稍后重试'));
    }
  };

  useEffect(() => () => stopGenPolling(), []);

  // 切换项目：旧项目的任务继续在后台跑，但轮询与草稿必须立刻停止/清空，避免结果落到新项目
  useEffect(() => {
    stopGenPolling();
    setGenTaskId(null);
    setGenTaskResultId(null);
    setGenProgress(null);
    setGenLoading(false);
    setGenCases([]);
    setGenModule(undefined);
    setGenEndpoints([]);
  }, [projectId]);

  // 测试点变化后把历史条数收敛到新上限，避免受控输入显示一个后端会静默下调的值
  useEffect(() => {
    const max = Math.max(50, genPoints.length * 4);
    setGenCount((current) => (current && current > max ? max : current));
  }, [genPoints.length]);

  // 通知深链：/ai?case_task=id 直接恢复对应任务的进度或结果
  const caseTaskParam = Number(new URLSearchParams(location.search).get('case_task')) || null;
  useEffect(() => {
    if (!caseTaskParam) caseTaskHandledRef.current = null;
  }, [caseTaskParam]);
  useEffect(() => {
    if (!caseTaskParam || !projectId || caseTaskHandledRef.current === caseTaskParam) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await readGenerationTaskWithPoints(caseTaskParam);
        if (cancelled) return;
        if (data.project_id !== project?.id) {
          message.warning('该生成任务属于其他项目，已忽略');
          return;
        }
        if (data.status === 'succeeded' && data.consumed) {
          message.info('该生成结果已导入过');
          return;
        }
        if (data.points?.length) {
          setGenPoints(data.points);
          setGenOpen(true);
        }
        if (data.status === 'running') {
          setGenTaskId(data.id);
          setGenProgress(data.progress);
          setGenLoading(true);
          startGenPolling(data.id);
        } else {
          await settleGenTask(data, true);
          setGenOpen(true);
        }
      } catch {
        if (!cancelled) message.error('载入用例生成任务失败');
      } finally {
        if (!cancelled) {
          caseTaskHandledRef.current = caseTaskParam;
          navigate('/ai', { replace: true });
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseTaskParam, projectId]);

  const removeGenCase = (index: number) => {
    setGenCases((prev) => prev.filter((_, i) => i !== index));
  };

  const importGenCases = async () => {
    // 模块留空且恰选一个端时，服务端按「一级模块=端名」约定自动对齐模块归属
    const { data } = await importGeneratedCases({ project_id: projectId, module_id: genModule, endpoint_ids: genEndpoints, cases: genCases });
    const endpointNote = genEndpoints.length ? `，涉及端已归属 ${genEndpoints.length} 个端` : '';
    message.success(`已导入 ${data.inserted} 条用例到用例库${endpointNote}`);
    if (genTaskResultId) {
      try {
        await consumeGenerationTask(genTaskResultId as number);
      } catch {
        message.warning('任务状态标记失败，重新打开可能再次显示本次草稿');
      }
      setGenTaskResultId(null);
    }
    completeRefTodos('gen_cases');
    setGenCases([]);
  };


  const genCaseColumns = [
    {
      title: '标题',
      dataIndex: 'title',
      ellipsis: true,
      render: (v: string, record: any) => (
        <span>
          {v}
          {record.duplicate_of && (
            <Tooltip title={duplicateHint(record)}>
              <Tag color="orange" style={{ marginLeft: 8 }}>疑似重复</Tag>
            </Tooltip>
          )}
        </span>
      ),
    },
    { title: '优先级', dataIndex: 'priority', width: 70 },
    { title: '类型', dataIndex: 'type', width: 80 },
    { title: '步骤', dataIndex: 'steps', width: 60, render: (v: string[]) => `${v?.length || 0} 步` },
    { title: '标签', dataIndex: 'tags', width: 120, render: (v: string[]) => v?.join(', ') },
    {
      title: '操作',
      width: 60,
      render: (_: unknown, record: any, index: number) =>
        record.duplicate_of ? (
          <Tooltip title="跳过这条，不导入">
            <Button size="small" type="text" icon={<CloseOutlined />} aria-label="跳过这条" onClick={() => removeGenCase(index)} />
          </Tooltip>
        ) : null,
    },
  ];


  return {
    genCaseColumns,
    extractOpen, setExtractOpen, extractInput, setExtractInput, extracting, setExtracting, points, setPoints, genOpen, setGenOpen, genPoints, setGenPoints, genLoading, setGenLoading, genCases, setGenCases, genTaskId, setGenTaskId, genTaskResultId, setGenTaskResultId, genProgress, setGenProgress, precheck, setPrecheck, genCount, setGenCount, genStyle, setGenStyle, genTemplateId, setGenTemplateId, genTemplates, setGenTemplates, genModule, setGenModule, genEndpoints, setGenEndpoints, modules, setModules, endpointOptions, setEndpointOptions, loadModules, loadGenTemplates, loadEndpoints, runExtract, genPollTimerRef, genPollTokenRef, caseTaskHandledRef, projectIdRef, stopGenPolling, settleGenTask, startGenPolling, cancelGenTask, runGenerate, caseTaskParam, removeGenCase, importGenCases,
  };
}
