import { useEffect, useState } from 'react';
import { Alert, App as AntApp, Button, Modal, Select, Space, Tag } from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import {
  createExecutionRound,
  fetchExecutionRound,
  fetchVersion,
  fetchVersions,
} from '../api/executeClient';
import { errorText } from '../../../shared/lib/errorText';

interface Props {
  caseId: number;
  projectId: number;
  caseTitle?: string;
  versionId?: number;
  size?: 'small' | 'middle' | 'large';
  type?: 'link' | 'default' | 'primary';
}

export default function ExecuteCaseButton({ caseId, projectId, caseTitle, versionId, size = 'small', type = 'link' }: Props) {
  const navigate = useNavigate();
  const { message } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  // 弹窗只在首次打开后挂载：用例库每行一个执行按钮，常驻 50 个关闭态弹窗（含下拉与提示子树）代价很高。
  const [everOpened, setEverOpened] = useState(false);
  const [loading, setLoading] = useState(false);
  const [versions, setVersions] = useState<any[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState<number | undefined>(versionId);
  const [rounds, setRounds] = useState<any[]>([]);
  const [runningRoundCount, setRunningRoundCount] = useState(0);
  const [selectedRoundId, setSelectedRoundId] = useState<number | undefined>();
  const [caseInVersion, setCaseInVersion] = useState<boolean | null>(versionId ? true : null);
  const [versionCaseCount, setVersionCaseCount] = useState(0);
  const [versionLoading, setVersionLoading] = useState(false);

  const loadVersion = async (nextVersionId: number) => {
    setVersionLoading(true);
    setSelectedVersionId(nextVersionId);
    setSelectedRoundId(undefined);
    setCaseInVersion(null);
    setVersionCaseCount(0);
    try {
      const data = await fetchVersion(nextVersionId);
      const inVersion = (data.cases || []).some((item: any) => Number(item.id) === Number(caseId));
      setCaseInVersion(inVersion);
      setVersionCaseCount((data.cases || []).length);
      const running = (data.rounds || []).filter((round: any) => round.status === 'running');
      setRunningRoundCount(running.length);
      const checked = await Promise.all(running.map(async (round: any) => {
        try {
          const execution = await fetchExecutionRound(round.id);
          return execution.cases?.some((item: any) => Number(item.id) === Number(caseId)) ? round : null;
        } catch {
          return null;
        }
      }));
      const available = checked.filter(Boolean) as any[];
      setRounds(available);
      setSelectedRoundId(available[0]?.id);
    } catch (error: any) {
      setRounds([]);
      setCaseInVersion(false);
      message.error(errorText(error, '版本执行信息加载失败'));
    } finally {
      setVersionLoading(false);
    }
  };

  const openExecute = async () => {
    setEverOpened(true);
    setOpen(true);
    setLoading(true);
    try {
      const data = await fetchVersions(projectId);
      setVersions(data || []);
      const initialVersionId = versionId || data?.[0]?.id;
      if (initialVersionId) await loadVersion(Number(initialVersionId));
    } catch (error: any) {
      setOpen(false);
      message.error(errorText(error, '执行入口加载失败'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && versionId && selectedVersionId !== versionId) void loadVersion(versionId);
  }, [open, versionId]);

  const start = async () => {
    if (!selectedVersionId || caseInVersion !== true) return;
    setLoading(true);
    try {
      let roundId = selectedRoundId;
      if (!roundId) {
        const data = await createExecutionRound(selectedVersionId);
        roundId = data.id;
        message.success('已创建执行轮次');
      }
      setOpen(false);
      window.open(`/execute/${roundId}?case_id=${caseId}`, '_blank');
    } catch (error: any) {
      message.error(errorText(error, '无法创建或进入执行轮次'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button size={size} type={type} icon={<PlayCircleOutlined />} onClick={() => void openExecute()}>
        执行
      </Button>
      {everOpened && (
        <Modal
          title="执行当前用例"
          open={open}
          onCancel={() => setOpen(false)}
          onOk={() => void start()}
          okText={selectedRoundId ? '进入执行' : versionCaseCount ? `创建轮次（${versionCaseCount} 条）并执行` : '创建轮次并执行'}
          confirmLoading={loading || versionLoading}
          okButtonProps={{ disabled: caseInVersion !== true || !selectedVersionId || (runningRoundCount > 0 && !selectedRoundId) }}
          destroyOnHidden
        >
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <div style={{ color: '#59636e', fontSize: 13 }}>
              {caseTitle ? <><Tag color="blue">当前用例</Tag>{caseTitle}</> : '请选择执行范围'}
            </div>
            <Select
              value={selectedVersionId}
              style={{ width: '100%' }}
              placeholder="选择版本"
              loading={versionLoading}
              onChange={(value) => void loadVersion(Number(value))}
              options={versions.map((item) => ({ value: item.id, label: `${item.name}${item.status === 'archived' ? '（已归档）' : ''}` }))}
            />
            {caseInVersion === false && <Alert type="warning" showIcon message="当前用例不属于所选版本" description="请选择包含该用例的版本后再执行。" />}
            {caseInVersion === true && !rounds.length && runningRoundCount === 0 && (
              <Alert
                type="info"
                showIcon
                message="当前版本没有进行中的轮次"
                description={`点击确定将创建包含该版本全部 ${versionCaseCount} 条用例的新轮次，并进入当前用例的执行页面。`}
              />
            )}
            {caseInVersion === true && !rounds.length && runningRoundCount > 0 && <Alert type="warning" showIcon message="进行中的轮次未包含当前用例" description="当前轮次范围已冻结，请先结束当前轮次，再创建包含该用例的新轮次。" />}
            {caseInVersion === true && rounds.length > 0 && (
              <Select
                value={selectedRoundId}
                style={{ width: '100%' }}
                placeholder="选择进行中的轮次"
                onChange={setSelectedRoundId}
                options={rounds.map((item) => ({ value: item.id, label: `${item.name} · 已执行 ${item.exec_count || 0}/${item.case_count || 0}` }))}
              />
            )}
          </Space>
        </Modal>
      )}
    </>
  );
}
