/** AI 工作台：助手相关弹窗（提取/生成/分析/预检）。 */
import { Input, Button, Space, Tag, Card, Modal, Select, App as AntApp, InputNumber } from 'antd';
import { CopyOutlined, CheckCircleOutlined } from '@ant-design/icons';
import { ResizableTable } from '../../../shared/ui';
import { copyText as copyToClipboard } from '../../../shared/lib/clipboard';
import { CasePrecheckModal } from '../../../features/requirement-case-generation';

import AiMcpTab from './AiMcpTab';
import AiSkillsTab from './AiSkillsTab';
import type { useAiWorkbench } from '../model/useAiWorkbench';
import { FailureTriage } from '../../../features/ai';



export default function AssistantDialogs({ ctx }: { ctx: ReturnType<typeof useAiWorkbench> }) {
  const {
    analysis,
    setAnalysis,
    selectedRound,
    copyText,
    extractOpen,
    setExtractOpen,
    extractInput,
    setExtractInput,
    extracting,
    points,
    genOpen,
    setGenOpen,
    genPoints,
    setGenPoints,
    genLoading,
    genCases,
    setGenCases,
    genTaskId,
    genProgress,
    precheck,
    setPrecheck,
    genCount,
    setGenCount,
    genStyle,
    setGenStyle,
    genTemplateId,
    setGenTemplateId,
    genTemplates,
    genModule,
    setGenModule,
    genEndpoints,
    setGenEndpoints,
    modules,
    endpointOptions,
    runExtract,
    cancelGenTask,
    runGenerate,
    importGenCases,
    genCaseColumns,
    message,
    mode,
  } = ctx;
  return (
<>
      <Modal title="AI 提取测试点" open={extractOpen} onCancel={() => setExtractOpen(false)} width={720}
        footer={null}>
        <Input.TextArea
          rows={6}
          value={extractInput}
          placeholder={'粘贴需求文档 / 接口描述 / 变更说明，例如：\n"登录功能支持账号密码登录、短信验证码登录；密码错误 5 次锁定 30 分钟；支持记住登录状态；"'}
          onChange={(e) => setExtractInput(e.target.value)}
          style={{ marginBottom: 12 }}
        />
        <Button type="primary" loading={extracting} onClick={runExtract} style={{ marginBottom: 16 }}>开始提取</Button>
        {points.length > 0 && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="muted">共 {points.length} 个测试点</span>
              <Space>
                <Button size="small" onClick={() => { setGenPoints(points); setExtractOpen(false); setGenOpen(true); }}>生成用例</Button>
              </Space>
            </div>
            <div style={{ maxHeight: 320, overflow: 'auto' }}>
              {points.map((p, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, padding: '6px 0', borderBottom: '1px solid #f0f1f4', fontSize: 13 }}>
                  <Tag color="geekblue">{p.category}</Tag>
                  <span style={{ flex: 1 }}>{p.point}</span>
                  {p.detail && <span className="muted" style={{ fontSize: 12 }}>{p.detail}</span>}
                </div>
              ))}
            </div>
          </>
        )}
      </Modal>

      {/* 生成用例 */}
      <Modal title="AI 生成用例" open={genOpen} onCancel={() => { setGenOpen(false); setGenCases([]); }} width={860}
        footer={null}>
        <div style={{ maxHeight: 140, overflow: 'auto', marginBottom: 12 }}>
          {genPoints.map((p, i) => (
            <div key={i} style={{ fontSize: 12, padding: '2px 0' }}>
              <Tag color="geekblue" style={{ fontSize: 11 }}>{p.category}</Tag>{p.point}
            </div>
          ))}
        </div>
        <Space wrap style={{ marginBottom: 12 }}>
          <span className="muted" style={{ fontSize: 13 }}>条数预算（参考约 {Math.max(50, genPoints.length * 4)} 条）：</span>
          <InputNumber min={1} max={Math.max(50, genPoints.length * 4)} value={genCount} onChange={(v: number | null) => setGenCount(v ?? undefined)} style={{ width: 90 }} />
          <span className="muted" style={{ fontSize: 13 }}>风格：</span>
          <Select value={genStyle} onChange={setGenStyle} style={{ width: 100 }}
            options={[{ value: '简短', label: '简短' }, { value: '详细', label: '详细' }]} />
          <span className="muted" style={{ fontSize: 13 }}>模板：</span>
          <Select allowClear style={{ width: 150 }} value={genTemplateId} onChange={setGenTemplateId}
            placeholder="系统默认" options={genTemplates.map((t) => ({ value: t.id, label: t.name }))} />
          <span className="muted" style={{ fontSize: 13 }}>目标模块：</span>
          <Select allowClear style={{ width: 140 }} value={genModule} onChange={setGenModule}
            placeholder="未分类" options={modules.map((m) => ({ value: m.id, label: m.name }))} />
          <span className="muted" style={{ fontSize: 13 }}>涉及端：</span>
          <Select allowClear mode="multiple" maxTagCount="responsive" style={{ minWidth: 180 }} value={genEndpoints}
            onChange={setGenEndpoints} placeholder="不选=跨端链路"
            options={endpointOptions.map((e) => ({ value: e.id, label: e.name }))} />
          <Button type="primary" loading={genLoading && !genTaskId} onClick={() => runGenerate()} disabled={Boolean(genTaskId)}>生成</Button>
          {genTaskId && (
            <>
              <Button loading>
                生成中{genProgress?.total ? ` ${genProgress.done}/${genProgress.total} 批` : '…'}{genProgress?.cases ? `（${genProgress.cases} 条）` : ''}
              </Button>
              <Button danger onClick={() => void cancelGenTask()}>取消</Button>
            </>
          )}
        </Space>
        {genCases.length > 0 && (
          <>
            <ResizableTable size="small" rowKey={(_, i) => String(i)} dataSource={genCases} columns={genCaseColumns as any}
              pagination={false} />
            <Space>
              <Button type="primary" icon={<CheckCircleOutlined />} onClick={importGenCases}>导入用例库</Button>
              <Button onClick={() => copyText(JSON.stringify(genCases, null, 2))}>复制 JSON</Button>
            </Space>
          </>
        )}
      </Modal>

      {/* 失败分析结果 */}
      <Modal title="AI 失败用例分析" open={Boolean(analysis)} onCancel={() => setAnalysis(null)} width={780} footer={null}>
        <div style={{ marginBottom: 16 }}>
          <FailureTriage roundId={selectedRound} />
        </div>
        {analysis?.bug_reports?.map((b: any, i: number) => (
          <Card key={i} size="small" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <b>{i + 1}. {b.title}</b>
              <Space>
                <Tag color={b.severity === '高' ? 'red' : b.severity === '中' ? 'orange' : 'blue'}>{b.severity}</Tag>
                <Button size="small" icon={<CopyOutlined />} onClick={() => copyText(JSON.stringify(b, null, 2))} />
              </Space>
            </div>
            <div style={{ fontSize: 13, marginTop: 8 }}>
              <div className="muted">复现步骤</div>
              {(b.reproduction_steps || []).map((s: string, j: number) => <div key={j}>{j + 1}. {s}</div>)}
              <div className="muted" style={{ marginTop: 4 }}>预期：{b.expected}</div>
              <div style={{ color: '#c0392b' }}>实际：{b.actual}</div>
              {b.suggestion && <div className="muted" style={{ marginTop: 4 }}>建议：{b.suggestion}</div>}
            </div>
          </Card>
        ))}
      </Modal>



      <CasePrecheckModal
        precheck={precheck}
        onUseExisting={() => {
          setPrecheck(null);
          setGenOpen(false);
          setGenCases([]);
          message.info('目标需求点已有关联用例，本次未重复生成');
        }}
        onRegenerate={() => {
          setPrecheck(null);
          runGenerate(true);
        }}
        onCancel={() => setPrecheck(null)}
      />
</>
  );
}
