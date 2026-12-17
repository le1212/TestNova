/**
 * 接口测试工作台（对齐 Postman）：
 * - 主视图切换（Segmented，按项目记忆）：调试视图 | 接口定义视图（DefinitionWorkbench）
 * - 调试视图左侧栏三分区：集合（文件夹树，支持拖拽移动/重命名/删除）、环境、历史
 * - 调试工作区自上而下：请求标签栏（右侧环境选择 + 变量面板）→ 面包屑（集合 › 文件夹 › 请求 + 保存）→
 *   请求行（方法 + 地址 + 发送/仅发送）→ 页签（文档 | 参数 | 请求头 | 请求体 | 断言）
 * - 响应区：状态灯/耗时/大小、Pretty·Raw、行号 + JSON 语法高亮、断言 n/n、复制/下载/重发
 * - 快捷键：Ctrl+Enter 发送、Ctrl+S 保存；参数与请求头支持批量编辑（key:value 每行一条）
 */
import { Button, Segmented, Tabs, Tag, Tooltip } from 'antd';
import { CloseOutlined, CopyOutlined, DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, ResizableTable } from '../../../shared/ui';
import { CodeLines } from '../lib/codeLines';
import { OPERATOR_OPTIONS, statusColor, formatBytes, resultBadge } from '../model/apiTestShared';
export function ApiTestResponsePane({ view }: { view: any }) {
  const { respViewMode, setRespViewMode, updateTab, tab, sendTab, copyText, downloadResponse, respView, assertionDetails, passedAssertions } = view;
  const renderRespHead = () => (
    <div className="api-resp-head">
      <div className="api-resp-meta">
        {tab.sending ? (
          <span className="muted">请求发送中…</span>
        ) : respView ? (
          <>
            <span className="api-status-chip" style={{ color: statusColor(respView.status) }}>
              <i className="api-status-lamp" style={{ background: statusColor(respView.status), boxShadow: `0 0 0 3px ${statusColor(respView.status)}22` }} />
              {respView.status || '—'} {respView.status_text}
            </span>
            <span className="api-meta">{respView.duration_ms} ms</span>
            <span className="api-meta">{formatBytes(respView.size)}{respView.truncated ? '（已截断）' : ''}</span>
            {tab.historyView ? <Tag color="blue" style={{ marginRight: 0 }}>历史 #{tab.historyView.id}</Tag> : resultBadge(respView.result)}
          </>
        ) : null}
      </div>
      <div className="api-resp-actions">
        {respView && (
          <>
            <Segmented
              size="small"
              value={respViewMode}
              onChange={(v: any) => setRespViewMode(v as 'pretty' | 'raw')}
              options={[{ label: 'Pretty', value: 'pretty' }, { label: 'Raw', value: 'raw' }]}
            />
            <Tooltip title="复制响应">
              <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => void copyText(respView.body_text)} />
            </Tooltip>
            <Tooltip title="保存响应为文件">
              <Button size="small" type="text" icon={<DownloadOutlined />} onClick={() => downloadResponse(respView)} />
            </Tooltip>
          </>
        )}
        {tab.historyView ? (
          <Button size="small" type="text" icon={<CloseOutlined />} onClick={() => updateTab(tab.key, { historyView: null })}>关闭预览</Button>
        ) : (
          <Tooltip title="重新发送（Ctrl+Enter）">
            <Button size="small" type="text" icon={<ReloadOutlined />} disabled={tab.sending} onClick={() => void sendTab(tab)} />
          </Tooltip>
        )}
      </div>
    </div>
  );

  const renderRespContent = () => {
    if (tab.sending) {
      return (
        <div className="api-empty">
          <GrokBall emotion={GROK_EMOTION.thinking} size={64} lite />
          <div>正在发送请求…</div>
        </div>
      );
    }
    if (tab.sendError) {
      return (
        <div className="api-error-panel">
          <b>请求失败</b>
          <div>{tab.sendError}</div>
          <div className="api-error-hint">请检查地址、环境与网络；相对地址需要选择已配置基础地址的运行环境</div>
        </div>
      );
    }
    if (!respView) {
      return (
        <div className="api-empty">
          <GrokBall emotion={GROK_EMOTION.curious} size={72} lite />
          <div>发送请求后，响应体、断言结果与响应头会显示在这里（Ctrl+Enter 快速发送）</div>
        </div>
      );
    }
    if (tab.historyView) {
      return (
        <div className="api-resp-body">
          <div className="api-history-banner">
            <span>历史记录 #{tab.historyView.id} · {tab.historyView.method} {tab.historyView.url} · 仅保留响应前 2000 字符</span>
          </div>
          {tab.historyView.assertionSummary && <div className="api-assert-summary">断言未通过：{tab.historyView.assertionSummary}</div>}
          <div className="api-code"><CodeLines text={respView.body_text} highlight={respViewMode === 'pretty'} /></div>
        </div>
      );
    }
    return (
      <div className="api-resp-body">
        <Tabs
          size="small"
          activeKey={tab.respTab}
          onChange={(k: any) => updateTab(tab.key, { respTab: k })}
          items={[
            {
              key: 'body',
              label: '响应体',
              children: <div className="api-code"><CodeLines text={respView.body_text} highlight={respViewMode === 'pretty'} /></div>,
            },
            {
              key: 'assertions',
              label: assertionDetails.length
                ? <span className={passedAssertions === assertionDetails.length ? 'api-assert-ok' : 'api-assert-bad'}>断言 {passedAssertions}/{assertionDetails.length}</span>
                : '断言 (0)',
              children: !assertionDetails.length ? (
                <div className="api-kv-hint muted">本次请求未启用断言，仅连通性验证（可在上方「断言」页签配置）</div>
              ) : (
                assertionDetails.map((a: any, i: any) => (
                  <div key={i} className="api-assert-card">
                    <div className="api-assert-card-top">
                      {a.passed ? <Tag color="green" style={{ marginRight: 0 }}>通过</Tag> : <Tag color="red" style={{ marginRight: 0 }}>失败</Tag>}
                      <b>{a.path}</b>
                      <span className="muted">{OPERATOR_OPTIONS.find((op: any) => op.value === a.operator)?.label || a.operator}</span>
                    </div>
                    <div className="muted api-assert-detail">
                      期望 <b>{String(a.value ?? '存在')}</b> · 实际 <b style={{ color: a.passed ? undefined : '#c0392b' }}>{String(a.actual ?? '（不存在）').slice(0, 200)}</b>
                    </div>
                    {!a.passed && <div className="api-assert-msg">{a.message}</div>}
                  </div>
                ))
              ),
            },
            ...((respView.script_tests?.length || respView.script_log?.length || respView.env_writes?.length) ? [{
              key: 'scriptRun',
              label: (() => {
                const tests = respView.script_tests || [];
                const passed = tests.filter((t: any) => t.passed).length;
                return tests.length
                  ? <span className={passed === tests.length ? 'api-assert-ok' : 'api-assert-bad'}>脚本运行 {passed}/{tests.length}</span>
                  : '脚本运行';
              })(),
              children: (
                <div className="api-script-run">
                  {!!respView.env_writes?.length && (
                    <div className="api-env-writes">
                      已写入环境变量：
                      {respView.env_writes.map((name: any) => <Tag key={name} bordered={false} style={{ marginRight: 4 }}>{name}</Tag>)}
                    </div>
                  )}
                  {respView.script_tests?.map((t: any, i: any) => (
                    <div key={i} className="api-assert-card">
                      <div className="api-assert-card-top">
                        {t.passed ? <Tag color="green" style={{ marginRight: 0 }}>通过</Tag> : <Tag color="red" style={{ marginRight: 0 }}>失败</Tag>}
                        <b>{t.name}</b>
                      </div>
                      {!t.passed && t.error && <div className="api-assert-msg">{t.error}</div>}
                    </div>
                  ))}
                  {!!respView.script_log?.length && (
                    <details className="api-script-log">
                      <summary>控制台输出（{respView.script_log.length}）</summary>
                      <pre>{respView.script_log.join(String.fromCharCode(10))}</pre>
                    </details>
                  )}
                </div>
              ),
            }] : []),
            {
              key: 'headers',
              label: `响应头 (${respView.headers.length})`,
              children: (
                <ResizableTable
                  size="small"
                  pagination={false}
                  rowKey={(_: any, i: any) => String(i)}
                  dataSource={respView.headers}
                  columns={[
                    { title: '名称', dataIndex: 'key', width: 240 },
                    { title: '值', dataIndex: 'value', render: (v: string) => <span style={{ wordBreak: 'break-all' }}>{v}</span> },
                  ]}
                />
              ),
            },
          ]}
        />
      </div>
    );
  };

  return (
    <>
      {renderRespHead()}
      {renderRespContent()}
    </>
  );
}
