/** 用户名密码登录页面，以及令牌初始化。 */
import { Form, Input, Button } from 'antd';
import { LockOutlined, UserOutlined, RightOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { login, useStore } from '../entities/session';
import { safeRedirectTarget } from '../shared/lib/redirects';

function MockCaseCard({
  id, title, status, style,
}: {
  id: string;
  title: string;
  status: { text: string; color: string };
  style?: React.CSSProperties;
}) {
  return (
    <div className="mock-card" style={style}>
      <div className="mock-card-head">
        <span className="mock-card-id">{id}</span>
        <span className="mock-card-status" style={{ color: status.color, borderColor: status.color }}>
          {status.text}
        </span>
      </div>
      <div className="mock-card-title">{title}</div>
      <div className="mock-card-steps">
        {[1, 2, 3].map((i) => (
          <div className="mock-step" key={i}>
            <span className="mock-step-dot" />
            <span className="mock-step-line" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Login() {
  const navigate = useNavigate();
  const setUser = useStore((s) => s.setUser);

  const onFinish = async (values: { username: string; password: string }) => {
    const { data } = await login(values);
    localStorage.setItem('tcm_token', data.token);
    localStorage.setItem('tcm_user', JSON.stringify(data.user));
    setUser(data.user);
    // 从登录页回跳（如 MCP 授权页）：只接受站内相对路径
    const redirect = safeRedirectTarget(new URLSearchParams(window.location.search).get('redirect'));
    navigate(redirect || '/projects', { replace: true });
  };

  return (
    <div className="login-page">
      <div className="login-side">
        <div className="login-side-glow" />
        <div className="login-side-grid" />

        <div className="login-brand">
          <span className="login-brand-dot" />
          <span className="login-brand-name">测试管理系统</span>
        </div>

        <div className="login-side-body">
          <h1 className="login-slogan">
            让用例管理
            <br />
            简单、高效、有据可循
          </h1>
          <p className="login-sub">
            导入即用 · 版本圈定 · 专注执行 · AI 辅助生成
          </p>

          <div className="mock-stage">
            <MockCaseCard
              id="TC-001"
              title="微信授权登录成功跳转主页"
              status={{ text: '通过', color: '#4ade80' }}
              style={{ '--r': '-5deg', zIndex: 1 } as React.CSSProperties}
            />
            <MockCaseCard
              id="TC-021"
              title="订单支付超时自动取消"
              status={{ text: '失败', color: '#f87171' }}
              style={{ '--r': '4deg', zIndex: 2 } as React.CSSProperties}
            />
            <MockCaseCard
              id="TC-045"
              title="异形屏适配与安全区避让"
              status={{ text: '跳过', color: '#94a3b8' }}
              style={{ '--r': '-1deg', zIndex: 3 } as React.CSSProperties}
            />
            <div className="mock-stage-ring" />
          </div>
        </div>

        <div className="login-side-foot">
          <span>项目独立隔离</span>
          <span className="login-foot-dot">·</span>
          <span>执行记录可追溯</span>
          <span className="login-foot-dot">·</span>
          <span>数据本地存储</span>
        </div>
      </div>

      <div className="login-form-side">
        <div className="login-form-box">
          <div className="login-form-head">
            <span className="login-form-logo">T</span>
            <div>
              <div className="login-form-title">欢迎回来</div>
            </div>
          </div>

          <Form onFinish={onFinish} size="large" className="login-form">
            <Form.Item name="username" rules={[{ required: true, message: '请输入用户名' }]}>
              <Input prefix={<UserOutlined style={{ color: '#9aa3af' }} />} placeholder="用户名" />
            </Form.Item>
            <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
              <Input.Password prefix={<LockOutlined style={{ color: '#9aa3af' }} />} placeholder="密码" />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" block className="login-btn">
                登 录 <RightOutlined />
              </Button>
            </Form.Item>
          </Form>
        </div>
      </div>
    </div>
  );
}
