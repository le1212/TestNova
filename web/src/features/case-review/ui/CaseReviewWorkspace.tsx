/**
 * 用例评审工作台（对标 MeterSphere 评审详情页）。
 * - 评审项列表（用例标题/优先级/结论/评审人/评论）+ 逐条给结论（仅评审人可写）
 * - 进度统计 + 发起人完成/取消入口
 * - 通知深链：/case-reviews/:id（review_id 直达）
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Button, Empty, Input, Modal, Popconfirm, Radio, Space, Spin, Table, Tag, Tooltip, message,
} from 'antd';
import { ArrowLeftOutlined, CheckOutlined, CloseOutlined } from '@ant-design/icons';
import { fetchCaseReview, concludeCaseReviewItem, finishCaseReview, cancelCaseReview } from '../api/reviewClient';
import { useStore } from '../../../entities/session';
import { PageFrame, WorkspaceSection } from '../../../shared/ui';
import { errorText } from '../../../shared/lib/errorText';

interface ReviewDetail {
  id: number;
  project_id: number;
  name: string;
  status: 'pending' | 'finished' | 'cancelled';
  created_by_user_id: number | null;
  created_at: string;
  finished_at: string | null;
  item_count: number;
  concluded_count: number;
  reviewer_names: string | null;
}

interface ReviewItem {
  id: number;
  review_id: number;
  case_id: number | null;
  conclusion: '待评审' | '通过' | '不通过';
  reviewer_user_id: number | null;
  comment: string;
  reviewed_at: string | null;
  title: string | null;
  priority: string | null;
  case_status: string | null;
  reviewer_name: string | null;
}

const CONCLUSION_META: Record<ReviewItem['conclusion'], { color: string }> = {
  待评审: { color: 'default' },
  通过: { color: 'success' },
  不通过: { color: 'error' },
};

const STATUS_META: Record<ReviewDetail['status'], { label: string; color: string }> = {
  pending: { label: '评审中', color: 'processing' },
  finished: { label: '已完成', color: 'success' },
  cancelled: { label: '已取消', color: 'default' },
};

const PRIORITY_COLOR: Record<string, string> = { P0: '#c0392b', P1: '#d98e32', P2: '#2f4a7d', P3: '#8a8f98' };

export default function CaseReview() {
  const { id } = useParams();
  const navigate = useNavigate();
  const user = useStore((state) => state.user);
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [isCreator, setIsCreator] = useState(false);
  const [isReviewer, setIsReviewer] = useState(false);
  const [loading, setLoading] = useState(true);
  const [conclusionModal, setConclusionModal] = useState<ReviewItem | null>(null);
  const [conclusionValue, setConclusionValue] = useState<'通过' | '不通过'>('通过');
  const [conclusionComment, setConclusionComment] = useState('');
  const [saving, setSaving] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchCaseReview(id as string);
      setDetail(data.review);
      setItems(data.items || []);
      setIsCreator(Boolean(data.is_creator));
      setIsReviewer(Boolean(data.is_reviewer));
    } catch {
      message.error('评审不存在或无权访问');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void loadDetail(); }, [loadDetail]);

  const saveConclusion = async () => {
    if (!conclusionModal) return;
    setSaving(true);
    try {
      await concludeCaseReviewItem(id as string, conclusionModal.case_id as number, {
        conclusion: conclusionValue,
        comment: conclusionComment,
      });
      message.success('结论已保存');
      setConclusionModal(null);
      setConclusionComment('');
      await loadDetail();
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const finishReview = async () => {
    try {
      await finishCaseReview(id as string);
      message.success('评审已完成');
      await loadDetail();
    } catch (error: any) {
      message.error(errorText(error, '完成失败'));
    }
  };

  const cancelReview = async () => {
    try {
      await cancelCaseReview(id as string);
      message.success('评审已取消');
      await loadDetail();
    } catch (error: any) {
      message.error(errorText(error, '取消失败'));
    }
  };

  const columns = [
    {
      title: '用例', dataIndex: 'title', ellipsis: true,
      render: (value: string | null, record: ReviewItem) => (
        record.case_id && value ? <a onClick={() => window.open(`/cases/${record.case_id}`, '_blank')}>{value}</a> : '—'
      ),
    },
    {
      title: '优先级', dataIndex: 'priority', width: 72,
      render: (value: string | null) => (value ? <Tag color={PRIORITY_COLOR[value]}>{value}</Tag> : '—'),
    },
    {
      title: '结论', dataIndex: 'conclusion', width: 88,
      render: (value: ReviewItem['conclusion']) => <Tag color={CONCLUSION_META[value].color}>{value}</Tag>,
    },
    { title: '评审人', dataIndex: 'reviewer_name', width: 110, ellipsis: true, render: (value: string | null) => value || '—' },
    { title: '意见', dataIndex: 'comment', ellipsis: true, render: (value: string) => value || '—' },
    { title: '评审时间', dataIndex: 'reviewed_at', width: 160, ellipsis: true, render: (value: string | null) => value || '—' },
    {
      title: '', key: 'actions', width: 92,
      render: (_: unknown, record: ReviewItem) => (
        record.case_id && isReviewer && detail?.status === 'pending'
          ? <Button type="link" size="small" onClick={() => { setConclusionModal(record); setConclusionValue('通过'); setConclusionComment(record.comment || ''); }}>给结论</Button>
          : null
      ),
    },
  ];

  if (loading) {
    return <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}><Spin /></div>;
  }
  if (!detail) {
    return <Empty description="评审不存在或无权访问" style={{ paddingTop: 80 }} />;
  }

  const progressPercent = detail.item_count ? Math.round((detail.concluded_count / detail.item_count) * 100) : 0;

  return (
    <PageFrame
      title={detail.name}
      subtitle={(
        <Space size={8} wrap>
          <Tag color={STATUS_META[detail.status].color}>{STATUS_META[detail.status].label}</Tag>
          <span>{detail.concluded_count}/{detail.item_count} 已评审（{progressPercent}%）</span>
          <span className="muted">评审人：{detail.reviewer_names || '—'}</span>
        </Space>
      )}
      actions={(
        <Space>
          <Tooltip title="返回用例库"><Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/cases')} /></Tooltip>
          {isCreator && detail.status === 'pending' && (
            <>
              <Popconfirm title="确认完成评审？未评审项将保留待评审状态。" onConfirm={() => void finishReview()}>
                <Button type="primary" icon={<CheckOutlined />}>完成评审</Button>
              </Popconfirm>
              <Popconfirm title="取消后本评审停止，已给结论保留。确认？" onConfirm={() => void cancelReview()}>
                <Button danger icon={<CloseOutlined />}>取消评审</Button>
              </Popconfirm>
            </>
          )}
        </Space>
      )}
    >
      <WorkspaceSection title={`评审项（${items.length}）`}>
        <Table
          rowKey="id" size="small"
          columns={columns} dataSource={items}
          pagination={items.length > 20 ? { pageSize: 20, showTotal: (total) => `共 ${total} 条` } : false}
          rowClassName={(record) => (record.conclusion === '待评审' ? 'review-item-pending' : '')}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本评审没有评审项" /> }}
        />
      </WorkspaceSection>

      <Modal
        title={`评审结论：${conclusionModal?.title ?? ''}`}
        open={Boolean(conclusionModal)}
        onCancel={() => setConclusionModal(null)}
        onOk={() => void saveConclusion()}
        confirmLoading={saving}
        okText="保存结论"
        destroyOnClose
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Radio.Group value={conclusionValue} onChange={(event) => setConclusionValue(event.target.value as '通过' | '不通过')}>
            <Radio.Button value="通过">通过</Radio.Button>
            <Radio.Button value="不通过">不通过</Radio.Button>
          </Radio.Group>
          <Input.TextArea
            rows={3}
            placeholder="不通过时建议写明原因"
            value={conclusionComment}
            onChange={(event) => setConclusionComment(event.target.value)}
          />
          {conclusionValue === '通过' && conclusionModal?.case_status === 'draft' && (
            <div className="muted" style={{ fontSize: 12 }}>该用例当前为草稿，评审通过后将自动置为「已评审」。</div>
          )}
        </Space>
      </Modal>
    </PageFrame>
  );
}
