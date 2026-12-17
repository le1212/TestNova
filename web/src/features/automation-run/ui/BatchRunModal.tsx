/** 批量执行确认弹窗：环境选择 + 失败是否继续 + 已选场景清单，提交后打开运行中心。 */
import { useState } from 'react';
import { App as AntApp, Alert, Modal, Select, Space, Switch, Tag } from 'antd';
import { startAutomationRuns } from '../../../entities/automation';
import { errorText } from '../../../shared/lib/errorText';

type ScenarioLike = { id: number; name: string; format: string };

const FORMAT_LABEL: Record<string, string> = { steps: '步骤编排', script: 'Playwright 脚本', api: '接口流程' };

export default function BatchRunModal(props: {
  open: boolean;
  onClose: () => void;
  project: { id: number; name: string };
  scenarios: ScenarioLike[];
  environments: Array<{ name: string; base_url: string }>;
  onSubmitted: (runId: number) => void;
}) {
  const { open, onClose, project, scenarios, environments, onSubmitted } = props;
  const { message } = AntApp.useApp();
  const [environment, setEnvironment] = useState<string | undefined>();
  const [continueOnFailure, setContinueOnFailure] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    setSubmitting(true);
    try {
      const { data } = await startAutomationRuns({
        project_id: project.id,
        scenario_ids: scenarios.map((scenario) => scenario.id),
        environment: environment || undefined,
        continue_on_failure: continueOnFailure,
      });
      message.success(`已提交批量运行 #${data.id}（共 ${data.total_count} 个场景）`);
      onSubmitted(data.id);
      onClose();
    } catch (error: any) {
      message.error(errorText(error, '批量执行提交失败'));
    } finally { setSubmitting(false); }
  };

  return (
    <Modal
      title={`批量执行 ${scenarios.length} 个场景`}
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText="开始执行"
      okButtonProps={{ disabled: !scenarios.length, loading: submitting }}
      cancelText="取消"
      width={520}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <label className="automation-batch-field">
          <span>执行环境</span>
          <Select
            allowClear
            style={{ width: '100%' }}
            placeholder={environments.length ? '留空使用项目第一个已配置地址的环境' : '项目暂无环境'}
            value={environment}
            onChange={setEnvironment}
            options={environments.map((env) => ({ value: env.name, label: `${env.name}（${env.base_url || '未设 BASE_URL'}）` }))}
          />
        </label>
        <div className="automation-batch-field">
          <Space>
            <Switch size="small" checked={continueOnFailure} onChange={setContinueOnFailure} />
            <span>某个场景失败后继续执行其余场景</span>
          </Space>
        </div>
        {scenarios.length ? (
          <div className="automation-batch-list">
            {scenarios.map((scenario) => (
              <div className="automation-batch-row" key={scenario.id}>
                <span className="automation-batch-name">{scenario.name}</span>
                <Tag style={{ marginRight: 0 }}>{FORMAT_LABEL[scenario.format] || scenario.format}</Tag>
              </div>
            ))}
          </div>
        ) : (
          <Alert type="warning" showIcon message="尚未勾选任何场景" />
        )}
      </Space>
    </Modal>
  );
}
