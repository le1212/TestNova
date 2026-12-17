/** 执行失败分流：AI 评审对轮次失败用例逐条归类（产品/环境/数据/脚本/信息不足），仅建议不改数据。 */
import { useState } from 'react';
import { Alert, App as AntApp, Button, Tag } from 'antd';
import { runFailureTriage } from '../api/capabilities';

interface TriageItem {
  execution_id: number;
  case_title: string;
  priority?: string;
  category: string;
  label: string;
  confidence: number | null;
  needs_human: boolean;
  needs_evidence: boolean;
}

interface TriageFailure {
  execution_id: number;
  case_title: string;
  error: string;
}

interface TriageData {
  items: TriageItem[];
  failures: TriageFailure[];
  truncated: boolean;
  total_failed: number;
  model: string;
}

const CATEGORY_COLOR: Record<string, string> = {
  product_defect: 'red',
  environment: 'orange',
  test_data: 'gold',
  automation_script: 'purple',
  insufficient_info: 'default',
};

function confidencePercent(value: number | null): string | null {
  return typeof value === 'number' ? `${Math.round(value * 100)}%` : null;
}

export default function FailureTriage({ roundId }: { roundId: number | null }) {
  const { message } = AntApp.useApp();
  const [data, setData] = useState<TriageData | null>(null);
  const [loading, setLoading] = useState(false);

  const run = async () => {
    if (!roundId) {
      message.info('请先选择执行轮次');
      return;
    }
    setLoading(true);
    try {
      const response = await runFailureTriage<TriageData>({
        input: { round_id: roundId },
      });
      const result = response.data.data;
      setData(result);
      if (result.failures?.length) message.warning(`${result.failures.length} 条分流失败，已保留其余结果`);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ai-triage">
      <div className="ai-triage-toolbar">
        <div>
          <b>AI 失败分流</b>
          <div className="muted">按失败原因归类（产品 / 环境 / 数据 / 脚本 / 信息不足），结果仅供参考</div>
        </div>
        <Button size="small" loading={loading} onClick={() => void run()}>开始分流</Button>
      </div>
      {data && (
        <>
          {data.truncated && (
            <Alert type="warning" showIcon
              message={`失败用例共 ${data.total_failed} 条，单次最多分流 50 条，其余请分轮处理`} />
          )}
          <div className="decision-findings" role="list">
            {data.items.map((item) => {
              const confidence = confidencePercent(item.confidence);
              return (
                <div className="decision-finding" role="listitem" key={item.execution_id}>
                  <Tag color={CATEGORY_COLOR[item.category] || 'default'}>{item.label}</Tag>
                  <div className="decision-finding-body">
                    <div>{item.case_title}</div>
                    <div className="decision-finding-meta">
                      {item.priority && <span>{item.priority}</span>}
                      {item.needs_human
                        ? <Tag color="red">需人工判断</Tag>
                        : confidence && <span>置信度 {confidence}</span>}
                      {item.needs_evidence && <span>建议补充日志/截图等证据</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {data.failures.length > 0 && (
            <Alert type="error" showIcon
              message={`${data.failures.length} 条分流失败`}
              description={data.failures.map((f) => `${f.case_title}：${f.error}`).join('；')} />
          )}
        </>
      )}
    </div>
  );
}
