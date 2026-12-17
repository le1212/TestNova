/** 全局会话、当前项目状态，以及持久化的用例列表筛选条件。 */
import { create } from 'zustand';
import { fetchProjects, fetchOrganizations } from '../api/sessionApi';

/** loadProjects 的在途请求句柄：5s 窗口内的重复调用复用同一 Promise（见 loadProjects 实现）。 */
let loadProjectsInflight: { promise: Promise<void>; startedAt: number } | null = null;

export interface Project {
  id: number;
  name: string;
  code: string;
  description: string;
  status: 'active' | 'archived';
  case_count: number;
  version_count: number;
  module_count: number;
  last_executed_at: string | null;
  created_at: string;
  /** 所属组织（组织协作层，迁移 118）；NULL = 未分组 */
  org_id?: number | null;
  /** 当前用户在该项目内的角色码（逗号分隔），由 /projects 下发，用于成员管理等入口的可见性判定 */
  my_role_codes?: string | null;
  /** 当前用户在该项目内的权限码集合（逗号分隔），由 /projects 下发，供 can() 判定 */
  my_permissions?: string | null;
}

export interface Org {
  id: number;
  name: string;
  code: string | null;
  description: string;
  project_count: number;
  member_count: number;
}

interface AppState {
  user: { id: number; username: string; display_name: string; role: string; is_system_admin?: boolean } | null;
  org: Org | null;
  orgs: Org[];
  project: Project | null;
  projects: Project[];
  /** 项目切换代数：页面重建的触发条件，刷新时不递增。 */
  projectEpoch: number;
  caseFilters: Record<number, { filters: Record<string, any>; page: number; pageSize: number }>;
  setUser: (u: AppState['user']) => void;
  setOrg: (org: Org | null) => void;
  setProject: (p: Project | null) => void;
  setCaseFilters: (projectId: number, state: { filters: Record<string, any>; page: number; pageSize: number }) => void;
  loadProjects: () => Promise<void>;
}

function loadCaseFilters(): Record<number, { filters: Record<string, any>; page: number; pageSize: number }> {
  try {
    return JSON.parse(localStorage.getItem('tcm_case_filters') || '{}');
  } catch {
    return {};
  }
}

function projectStorageKey(userId?: number) {
  return `tcm_last_project_id_${userId || 'anonymous'}`;
}

function loadLastProjectId(userId?: number) {
  const id = Number(localStorage.getItem(projectStorageKey(userId)));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function saveLastProjectId(project: Project | null, userId?: number) {
  const key = projectStorageKey(userId);
  if (project) localStorage.setItem(key, String(project.id));
  else localStorage.removeItem(key);
}

/** 组织上下文持久化（对齐项目切换器的按用户隔离键约定）。 */
function orgStorageKey(userId?: number) {
  return `tcm_last_org_id_${userId || 'anonymous'}`;
}

function loadLastOrgId(userId?: number): number | null {
  const id = Number(localStorage.getItem(orgStorageKey(userId)));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function saveLastOrgId(org: Org | null, userId?: number) {
  const key = orgStorageKey(userId);
  if (org) localStorage.setItem(key, String(org.id));
  else localStorage.removeItem(key);
}

/** 项目上下文快照版本：字段结构变更时递增，旧快照直接丢弃。 */
const PROJECT_SNAPSHOT_VERSION = 1;
/** 快照只用于首帧渲染，超过一天的列表可能已改名/归档，交给 /projects 覆盖。 */
const PROJECT_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

interface ProjectSnapshot {
  version: number;
  savedAt: number;
  projects: Project[];
  projectId: number | null;
  orgs: Org[];
  orgId: number | null;
}

function snapshotStorageKey(userId?: number) {
  return `tcm_projects_snapshot_${userId || 'anonymous'}`;
}

/** 读取当前用户的项目上下文快照；结构损坏或过期一律当作没有，绝不阻断启动。 */
function loadProjectSnapshot(userId?: number): ProjectSnapshot | null {
  if (!Number.isInteger(userId) || !userId) return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(snapshotStorageKey(userId)) || 'null') as ProjectSnapshot | null;
    if (!parsed || parsed.version !== PROJECT_SNAPSHOT_VERSION) return null;
    if (!Array.isArray(parsed.projects) || !parsed.projects.length) return null;
    if (!Number.isFinite(parsed.savedAt) || Date.now() - parsed.savedAt > PROJECT_SNAPSHOT_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveProjectSnapshot(state: { projects: Project[]; project: Project | null; orgs: Org[]; org: Org | null }, userId?: number) {
  if (!Number.isInteger(userId) || !userId || !state.projects.length) return;
  try {
    const snapshot: ProjectSnapshot = {
      version: PROJECT_SNAPSHOT_VERSION,
      savedAt: Date.now(),
      projects: state.projects,
      projectId: state.project?.id ?? null,
      orgs: state.orgs,
      orgId: state.org?.id ?? null,
    };
    localStorage.setItem(snapshotStorageKey(userId), JSON.stringify(snapshot));
  } catch {
    // 存储配额不足时放弃缓存，不影响正常请求链路
  }
}

/** 只改快照里的选中项（切换项目/组织后刷新仍回到同一上下文）。 */
function patchProjectSnapshot(patch: { projectId?: number | null; orgId?: number | null }, userId?: number) {
  const snapshot = loadProjectSnapshot(userId);
  if (!snapshot) return;
  try {
    localStorage.setItem(snapshotStorageKey(userId), JSON.stringify({ ...snapshot, ...patch }));
  } catch {}
}

/**
 * 首帧上下文：同步读回上次的项目/组织快照，让外壳导航和页面请求在 React 首次渲染前就拿到
 * project.id。这样刷新不会经历「导航缺组 → 项目到达 → 整页重挂」的两段式，也不会重复请求。
 * 快照只影响渲染，访问权限仍由每个服务端请求裁决。
 */
function initialProjectContext(): Pick<AppState, 'projects' | 'project' | 'orgs' | 'org'> {
  try {
    const userId = Number(JSON.parse(localStorage.getItem('tcm_user') || 'null')?.id);
    const snapshot = loadProjectSnapshot(userId);
    if (!snapshot) return { projects: [], project: null, orgs: [], org: null };
    const project = snapshot.projects.find((item) => item.id === snapshot.projectId) || snapshot.projects[0] || null;
    const org = (snapshot.orgs || []).find((item) => item.id === snapshot.orgId) || null;
    return { projects: snapshot.projects, project, orgs: snapshot.orgs || [], org };
  } catch {
    return { projects: [], project: null, orgs: [], org: null };
  }
}

export const useStore = create<AppState>((set, get) => ({
  user: null,
  ...initialProjectContext(),
  /** 项目切换代数：真实切换才递增，用来重建页面；刷新时快照已就位，不会误触发重挂。 */
  projectEpoch: 0,
  caseFilters: loadCaseFilters(),
  setUser: (u) => set({ user: u }),
  setOrg: (org) => {
    saveLastOrgId(org, get().user?.id);
    patchProjectSnapshot({ orgId: org?.id ?? null }, get().user?.id);
    set({ org });
  },
  setProject: (project) => {
    saveLastProjectId(project, get().user?.id);
    patchProjectSnapshot({ projectId: project?.id ?? null }, get().user?.id);
    set((state) => (state.project?.id === (project?.id ?? null)
      ? { project }
      : { project, projectEpoch: state.projectEpoch + 1 }));
  },
  setCaseFilters: (projectId, state) => {
    const next = { ...get().caseFilters, [projectId]: state };
    try {
      localStorage.setItem('tcm_case_filters', JSON.stringify(next));
    } catch {}
    set({ caseFilters: next });
  },
  loadProjects: async () => {
    // 5s 窗口内的重复调用直接复用在途/刚完成的结果：AppLayout 与 Projects 页刷新会各调一次，
    // /projects 是首屏最重接口，重复请求直接翻倍首屏延迟。
    const pending = loadProjectsInflight;
    if (pending && Date.now() - pending.startedAt < 5000) return pending.promise;
    const promise = (async () => {
      // 刷新服务端汇总数据时，保留用户当前选中的项目与组织上下文。
      // 两请求无顺序依赖（组织回退只看结果集合），并行化把引导瀑布从 4 级压到 3 级。
      const [projectsData, orgData] = await Promise.all([
        fetchProjects(),
        fetchOrganizations().catch(() => ({ organizations: [] as Org[] })),
      ]);
      const projects = projectsData as Array<Project & { org_id?: number | null }>;
      const orgs: Org[] = (orgData as { organizations: Org[] }).organizations as Org[];
      let org: Org | null = null;
      try {
        const lastOrgId = get().org?.id || loadLastOrgId(get().user?.id);
        org = orgs.find((candidate) => candidate.id === lastOrgId)
          // 组织上下文失效（被删/无权）时回退到当前项目所属组织，再退首个组织
          || orgs.find((candidate) => candidate.id === projects.find((p) => p.id === (get().project?.id || loadLastProjectId(get().user?.id)))?.org_id)
          || orgs[0]
          || null;
      } catch {
        // 组织上下文推导失败不阻断项目加载
        org = null;
      }
      saveLastOrgId(org, get().user?.id);
      // 组织上下文过滤项目列表：未选组织或组织已删时展示全部（「未分组」项目始终可见）
      const scoped = org ? projects.filter((project) => !project.org_id || project.org_id === org!.id) : projects;
      const currentId = get().project?.id || loadLastProjectId(get().user?.id);
      const selected = scoped.find((project) => project.id === currentId)
        || scoped.find((project) => project.status === 'active')
        || scoped[0]
        || null;
      // 只有项目真的变了才重建页面；快照命中时 selected 与已渲染项目一致，刷新不再二次挂载。
      const changed = get().project?.id !== (selected?.id ?? null);
      saveLastProjectId(selected, get().user?.id);
      saveProjectSnapshot({ projects, project: selected, orgs, org }, get().user?.id);
      set((state) => ({
        orgs,
        org,
        projects,
        project: selected,
        ...(changed ? { projectEpoch: state.projectEpoch + 1 } : {}),
      }));
    })();
    loadProjectsInflight = { promise, startedAt: Date.now() };
    try {
      await promise;
    } finally {
      // 失败也清 inflight：下次调用允许重试，不让失败结果缓存住
      if (loadProjectsInflight?.promise === promise) loadProjectsInflight = null;
    }
  },
}));
