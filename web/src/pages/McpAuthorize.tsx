/** MCP OAuth 授权页：AI 客户端拉起浏览器后，用户在这里确认一次授权即可完成接入。
 *  未登录会先跳到登录页，登录后自动回到本页继续；授权成功后自动跳回客户端。 */
import { useEffect, useState } from 'react';
import { Button } from 'antd';
import { CheckCircleFilled, SafetyCertificateOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { approveMcpOAuth, denyMcpOAuth, readMcpOAuthClient } from '../entities/ai';
import './McpAuthorize.css';

type Phase = 'confirm' | 'approving' | 'success' | 'error';

export default function McpAuthorize() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [phase, setPhase] = useState<Phase>('confirm');
  const [clientName, setClientName] = useState('AI 客户端');
  const [redirectUrl, setRedirectUrl] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  const codeChallenge = params.get('code_challenge') || '';
  const codeChallengeMethod = params.get('code_challenge_method') || 'S256';
  const state = params.get('state') || '';
  // 授权范围由用户在此选定：客户端请求里带 read 时预选只读，其余默认完整授权
  const [grantScope, setGrantScope] = useState<'read' | ''>(params.get('scope') === 'read' ? 'read' : '');

  useEffect(() => {
    const current = `${window.location.pathname}${window.location.search}`;
    if (!localStorage.getItem('tcm_token')) {
      navigate(`/login?redirect=${encodeURIComponent(current)}`, { replace: true });
      return;
    }
    if (!clientId || !redirectUri || !codeChallenge) {
      setPhase('error');
      setErrorMessage('授权链接不完整，请回到 AI 客户端重新发起接入');
      return;
    }
    readMcpOAuthClient(clientId)
      .then(({ data }) => setClientName(data.client_name || 'AI 客户端'))
      .catch(() => {
        setPhase('error');
        setErrorMessage('客户端信息已失效，请回到 AI 客户端重新发起接入');
      });
  }, [clientId, navigate, redirectUri, codeChallenge]);

  const approve = async () => {
    setPhase('approving');
    try {
      const { data } = await approveMcpOAuth({
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
        state: state || undefined,
        scope: grantScope || undefined,
      });
      setRedirectUrl(data.redirect_url);
      setPhase('success');
      // 留出一拍让用户看到成功反馈，再交还给客户端
      window.setTimeout(() => window.location.replace(data.redirect_url), 900);
    } catch (error: any) {
      setPhase('error');
      setErrorMessage(error?.response?.data?.error_description || '授权失败，请稍后重试');
    }
  };

  const deny = async () => {
    try {
      const { data } = await denyMcpOAuth({
        client_id: clientId,
        redirect_uri: redirectUri,
        state: state || undefined,
      });
      window.location.replace(data.redirect_url);
    } catch {
      navigate('/projects', { replace: true });
    }
  };

  return (
    <div className="mcp-authorize-page">
      <div className="mcp-authorize-card">
        <div className="mcp-authorize-brand">
          <span className="mcp-authorize-brand-dot" />
          测试管理系统
        </div>

        {phase === 'success' ? (
          <div className="mcp-authorize-result">
            <CheckCircleFilled className="mcp-authorize-result-icon is-success" />
            <h1>授权成功</h1>
            <Button type="primary" onClick={() => window.location.replace(redirectUrl)}>
              返回应用
            </Button>
          </div>
        ) : phase === 'error' ? (
          <div className="mcp-authorize-result">
            <SafetyCertificateOutlined className="mcp-authorize-result-icon is-error" />
            <h1>无法完成授权</h1>
            <p className="mcp-authorize-error">{errorMessage}</p>
            <Button onClick={() => navigate('/projects', { replace: true })}>返回项目列表</Button>
          </div>
        ) : (
          <>
            <h1 className="mcp-authorize-title">
              <span className="mcp-authorize-client">{clientName}</span>
              请求访问你的账号
            </h1>

            <div className="mcp-authorize-grant">
              <label className="mcp-authorize-grant-option">
                <input
                  type="radio"
                  name="mcp-grant-scope"
                  checked={grantScope === ''}
                  onChange={() => setGrantScope('')}
                />
                <span>
                  <strong>完整授权</strong>
                  <em>读取数据 + 在你的权限内创建用例、缺陷、轮次等</em>
                </span>
              </label>
              <label className="mcp-authorize-grant-option">
                <input
                  type="radio"
                  name="mcp-grant-scope"
                  checked={grantScope === 'read'}
                  onChange={() => setGrantScope('read')}
                />
                <span>
                  <strong>只读授权</strong>
                  <em>只能查询，所有写入操作会被拒绝——适合让 AI 先只做分析</em>
                </span>
              </label>
            </div>

            <p className="mcp-authorize-note">授权 7 天内有效；管理员重置密码或禁用账号会立即失效。</p>

            <div className="mcp-authorize-actions">
              <Button onClick={deny} disabled={phase === 'approving'}>
                拒绝
              </Button>
              <Button type="primary" loading={phase === 'approving'} onClick={approve}>
                允许授权
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
