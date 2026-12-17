/** 性能测试场景/运行/压力配置类型。 */
export interface Scenario {
  id: number;
  project_id: number;
  name: string;
  script: string;
  options_json: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface RunRow {
  id: number;
  scenario_id: number | null;
  scenario_name: string | null;
  project_id: number;
  status: 'running' | 'passed' | 'failed' | 'canceled' | 'error';
  exit_code: number | null;
  duration_ms: number | null;
  summary_json: string;
  series_json: string;
  thresholds_ok: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

/** 项目全量运行聚合（服务端 stats 口径，不受列表窗口限制）。 */
export interface RunStats {
  total: number;
  running: number;
  /** 失败/异常/阈值未通过 */
  failed: number;
}

export interface StageRow {
  key: number;
  duration: string;
  target: number;
}

export interface ThresholdRow {
  key: number;
  metric: string;
  stat: string;
  bound: number;
}
