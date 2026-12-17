/** 外部只读缺陷分享页，支持可选密码验证。 */
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Descriptions, Form, Input, Spin, Tag } from 'antd';
import { useParams } from 'react-router-dom';
import { readSharedDefect, STATUS_LABEL, verifySharedDefect } from '../entities/defect';
import { errorText } from '../shared/lib/errorText';
export default function ShareDefect() {
  const { token } = useParams();
  const [defect, setDefect] = useState<any>(null);
  const [error, setError] = useState('');
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!token) return;
    readSharedDefect(token)
      .then(({ data }) => { setDefect(data.defect); setRequiresPassword(false); })
      .catch((err) => {
        const nextError = errorText(err, '分享链接无效或已失效');
        setRequiresPassword(err.response?.status === 401);
        setError(nextError);
      });
  }, [token]);
  const verify = async () => {
    if (!token) return;
    setChecking(true); setError('');
    try {
      const { data } = await verifySharedDefect(token, password);
      setDefect(data.defect);
      setRequiresPassword(false);
      setError('');
    } catch (err: any) {
      setRequiresPassword(true);
      setError(errorText(err, '密码验证失败'));
    }
    finally { setChecking(false); }
  };
  if (requiresPassword) return <div style={{ maxWidth: 420, margin: '100px auto', padding: 24 }}><h2>请输入分享密码</h2>{error && <Alert type="error" message={error} style={{ marginBottom: 16 }} />}<Form onFinish={verify}><Input.Password value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /><Button type="primary" htmlType="submit" loading={checking} style={{ marginTop: 16 }}>查看缺陷</Button></Form></div>;
  if (error) return <div style={{ maxWidth: 760, margin: '80px auto', padding: 24 }}><Alert type="error" message={error} /></div>;
  if (!defect) return <div style={{ textAlign: 'center', padding: 100 }}><Spin size="large" /></div>;
  return <div style={{ maxWidth: 860, margin: '40px auto', padding: '0 20px' }}><Card title={<div><div style={{ fontSize: 12, color: '#667085' }}>{defect.project_name} · {defect.defect_no}</div><h1 style={{ margin: '4px 0 0', fontSize: 24 }}>{defect.title}</h1></div>}><Descriptions column={2} bordered size="small"><Descriptions.Item label="状态"><Tag color="blue">{STATUS_LABEL[defect.status] || defect.status}</Tag></Descriptions.Item><Descriptions.Item label="优先级">{defect.priority}</Descriptions.Item><Descriptions.Item label="严重程度">{defect.severity}</Descriptions.Item><Descriptions.Item label="类型">{defect.defect_type}</Descriptions.Item><Descriptions.Item label="环境" span={2}>{defect.environment || '未填写'}</Descriptions.Item></Descriptions><div style={{ marginTop: 24, whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>{defect.description || '暂无描述'}</div>{defect.cases?.length > 0 && <div style={{ marginTop: 24 }}><strong>关联用例</strong>{defect.cases.map((item: any) => <div key={item.id} style={{ marginTop: 4 }}>{item.external_id || `#${item.id}`} · {item.title}</div>)}</div>}{defect.requirements?.length > 0 && <div style={{ marginTop: 24 }}><strong>关联需求</strong>{defect.requirements.map((item: any, index: number) => <div key={index} style={{ marginTop: 4 }}>{item.requirement_name} · {item.requirement_point_title || '需求文档'}</div>)}</div>}</Card></div>;
}
