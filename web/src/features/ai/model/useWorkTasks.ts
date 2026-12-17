/**
 * AI 工作台会话任务列表（AI 工作台页与悬浮 Agent 抽屉共用）。
 * 提供任务列表的加载、插入、更新与移除，以及列表「最近活动时间」的定时刷新。
 * 数据源与映射口径与服务端 /ai/work-tasks 契约一一对应，避免两处视图各自维护映射。
 */
import { useCallback, useEffect, useState } from 'react';
import { listWorkTasks } from '../../../entities/ai';
import type { WorkTask } from './chatUtils';

/** 服务端任务记录 → 前端 WorkTask 视图（camelCase 对齐既有会话引擎契约）。 */
export function mapWorkTask(task: any): WorkTask {
  return {
    id: task.id,
    title: task.title,
    mode: task.mode,
    status: task.status,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    finishedAt: task.finished_at,
    artifactData: task.artifact_data,
  };
}

export function useWorkTasks(projectId: number | undefined) {
  const [workTasks, setWorkTasks] = useState<WorkTask[]>([]);
  const [activityNow, setActivityNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setActivityNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(() => {
    if (!projectId) {
      setWorkTasks([]);
      return Promise.resolve();
    }
    return listWorkTasks(projectId)
      .then(({ data }) => setWorkTasks((data || []).map(mapWorkTask)))
      .catch(() => undefined);
  }, [projectId]);

  const upsertCreated = useCallback((task: WorkTask) => {
    setWorkTasks((prev) => prev.some((item) => item.id === task.id) ? prev : [task, ...prev]);
  }, []);

  const patchTask = useCallback((taskId: number, patch: Partial<Pick<WorkTask, 'status' | 'updatedAt'>>) => {
    setWorkTasks((prev) => prev.map((task) => task.id === taskId ? { ...task, ...patch } : task));
  }, []);

  const removeTask = useCallback((taskId: number) => {
    setWorkTasks((prev) => prev.filter((task) => task.id !== taskId));
  }, []);

  return { workTasks, setWorkTasks, activityNow, load, upsertCreated, patchTask, removeTask };
}
