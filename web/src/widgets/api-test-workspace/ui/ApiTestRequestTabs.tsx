/**
 * 接口测试工作台（对齐 Postman）：
 * - 主视图切换（Segmented，按项目记忆）：调试视图 | 接口定义视图（DefinitionWorkbench）
 * - 调试视图左侧栏三分区：集合（文件夹树，支持拖拽移动/重命名/删除）、环境、历史
 * - 调试工作区自上而下：请求标签栏（右侧环境选择 + 变量面板）→ 面包屑（集合 › 文件夹 › 请求 + 保存）→
 *   请求行（方法 + 地址 + 发送/仅发送）→ 页签（文档 | 参数 | 请求头 | 请求体 | 断言）
 * - 响应区：状态灯/耗时/大小、Pretty·Raw、行号 + JSON 语法高亮、断言 n/n、复制/下载/重发
 * - 快捷键：Ctrl+Enter 发送、Ctrl+S 保存；参数与请求头支持批量编辑（key:value 每行一条）
 */

import { AutoComplete, Button, Input, Segmented, Select, Upload } from 'antd';
import type { TabsProps } from 'antd';
import { DeleteOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons';
import { prettyBody } from '../lib/codeLines';
import { KVPair, MultipartField, OPERATOR_OPTIONS, emptyHeader, parsePairs, parseFields, readFileBase64, PostmanScriptsPanel, pairsToBulk, bulkToPairs } from '../model/apiTestShared';
export function buildRequestTabs(view: any): TabsProps['items'] {
  const { paramBulk, setParamBulk, headerBulk, setHeaderBulk, editActive, folderOptions, editParams, message, tab, bodyMode, rawFormat, bodyDisabled, paramCount, headerCount, assertionCount, setBodyMode, patchAssertion } = view;
  const renderMultipart = () => {
    const fields = parseFields(tab.body);
    const write = (rows: MultipartField[]) => editActive({ body: JSON.stringify(rows) });
    const patchRow = (i: number, patch: Partial<MultipartField>) => write(fields.map((row: any, idx: any) => (idx === i ? { ...row, ...patch } : row)));
    return (
      <div>
        <div className="api-kv-row api-kv-head api-kv-row-type">
          <span /><span>字段名</span><span>值 / 文件</span><span>类型</span><span />
        </div>
        {fields.map((f: any, i: any) => (
          <div className="api-kv-row api-kv-row-type" key={i}>
            <input type="checkbox" checked={f.enabled !== false} onChange={(e: any) => patchRow(i, { enabled: e.target.checked })} />
            <Input size="small" placeholder="字段名" value={f.key} onChange={(e: any) => patchRow(i, { key: e.target.value })} />
            {f.type === 'file' ? (
              <div className="api-file-cell">
                <Upload
                  beforeUpload={(file: any) => {
                    readFileBase64(file)
                      .then((b64: any) => patchRow(i, { type: 'file', value: b64, file_name: file.name }))
                      .catch(() => message.error('读取文件失败'));
                    return false;
                  }}
                  showUploadList={false}
                  maxCount={1}
                >
                  <Button size="small" icon={<UploadOutlined />}>{f.file_name || '选择文件'}</Button>
                </Upload>
                <a className="api-file-reset" onClick={() => patchRow(i, { type: 'text', value: '', file_name: undefined })}>转为文本</a>
              </div>
            ) : (
              <Input size="small" placeholder="值，支持 {{变量}}" value={f.value} onChange={(e: any) => patchRow(i, { value: e.target.value })} />
            )}
            <Select
              size="small"
              value={f.type === 'file' ? 'file' : 'text'}
              popupMatchSelectWidth={false}
              onChange={(v: any) => patchRow(i, { type: v as 'text' | 'file', file_name: v === 'text' ? undefined : f.file_name })}
              options={[{ value: 'text', label: '文本' }, { value: 'file', label: '文件' }]}
            />
            <Button className="api-row-del" size="small" type="text" danger icon={<DeleteOutlined />} disabled={fields.length === 1} onClick={() => write(fields.filter((_: any, idx: any) => idx !== i))} />
          </div>
        ))}
        <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => write([...fields, { key: '', value: '', enabled: true, type: 'text' }])}>添加字段</Button>
      </div>
    );
  };

  const renderUrlencoded = () => {
    const pairs = parsePairs(tab.body);
    const write = (rows: KVPair[]) => editActive({ body: JSON.stringify(rows) });
    const patchRow = (i: number, patch: Partial<KVPair>) => write(pairs.map((row: any, idx: any) => (idx === i ? { ...row, ...patch } : row)));
    return (
      <div>
        <div className="api-kv-row api-kv-head">
          <span /><span>键</span><span>值</span><span />
        </div>
        {pairs.map((p: any, i: any) => (
          <div className="api-kv-row" key={i}>
            <input type="checkbox" checked={p.enabled !== false} onChange={(e: any) => patchRow(i, { enabled: e.target.checked })} />
            <Input size="small" placeholder="键" value={p.key} onChange={(e: any) => patchRow(i, { key: e.target.value })} />
            <Input size="small" placeholder="值，支持 {{变量}}" value={p.value} onChange={(e: any) => patchRow(i, { value: e.target.value })} />
            <Button className="api-row-del" size="small" type="text" danger icon={<DeleteOutlined />} disabled={pairs.length === 1} onClick={() => write(pairs.filter((_: any, idx: any) => idx !== i))} />
          </div>
        ))}
        <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => write([...pairs, { key: '', value: '', enabled: true }])}>添加字段</Button>
      </div>
    );
  };

  return [
    {
      key: 'docs',
      label: '文档',
      children: (
        <div className="api-docs">
          <div className="api-docs-row">
            <label className="api-docs-field">
              <span>请求名称</span>
              <Input size="small" placeholder="例如：获取用户列表" value={tab.name} onChange={(e: any) => editActive({ name: e.target.value })} />
            </label>
            <label className="api-docs-field">
              <span>所在文件夹</span>
              <AutoComplete
                size="small"
                value={tab.folder}
                options={folderOptions}
                onChange={(v: any) => editActive({ folder: String(v) })}
                placeholder="留空 = 集合根目录，可输入新文件夹路径（用 / 分层）"
                filterOption={(input: any, option: any) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
              />
            </label>
          </div>
          <label className="api-docs-field">
            <span>接口说明</span>
            <Input.TextArea
              rows={6}
              placeholder="接口用途、前置条件、预期结果……（随用例保存）"
              value={tab.description}
              onChange={(e: any) => editActive({ description: e.target.value })}
            />
          </label>
        </div>
      ),
    },
    {
      key: 'params',
      label: `参数${paramCount ? ` (${paramCount})` : ''}`,
      children: (
        <div>
          <div className="api-kv-toolbar">
            <span className="muted">与地址栏实时同步</span>
            <Button size="small" type="text" onClick={() => setParamBulk((v: any) => !v)}>{paramBulk ? '键值编辑' : '批量编辑'}</Button>
          </div>
          {paramBulk ? (
            <Input.TextArea
              className="api-bulk-area"
              value={pairsToBulk(tab.params)}
              spellCheck={false}
              placeholder={'page:1\nsize:20'}
              onChange={(e: any) => editParams(bulkToPairs(e.target.value))}
            />
          ) : (
            <>
              <div className="api-kv-row api-kv-head">
                <span /><span>键</span><span>值</span><span />
              </div>
              {tab.params.map((p: any, i: any) => (
                <div className="api-kv-row" key={i}>
                  <input type="checkbox" checked={p.enabled !== false} onChange={(e: any) => editParams(tab.params.map((row: any, idx: any) => (idx === i ? { ...row, enabled: e.target.checked } : row)))} />
                  <Input size="small" placeholder="参数名" value={p.key} onChange={(e: any) => editParams(tab.params.map((row: any, idx: any) => (idx === i ? { ...row, key: e.target.value } : row)))} />
                  <Input size="small" placeholder="值，支持 {{变量}}" value={p.value} onChange={(e: any) => editParams(tab.params.map((row: any, idx: any) => (idx === i ? { ...row, value: e.target.value } : row)))} />
                  <Button className="api-row-del" size="small" type="text" danger icon={<DeleteOutlined />} disabled={tab.params.length === 1} onClick={() => editParams(tab.params.filter((_: any, idx: any) => idx !== i))} />
                </div>
              ))}
            </>
          )}
        </div>
      ),
    },
    {
      key: 'headers',
      label: `请求头${headerCount ? ` (${headerCount})` : ''}`,
      children: (
        <div>
          <div className="api-kv-toolbar">
            <span className="muted">取消勾选即不发送</span>
            <Button size="small" type="text" onClick={() => setHeaderBulk((v: any) => !v)}>{headerBulk ? '键值编辑' : '批量编辑'}</Button>
          </div>
          {headerBulk ? (
            <Input.TextArea
              className="api-bulk-area"
              value={pairsToBulk(tab.headers)}
              spellCheck={false}
              placeholder={'Content-Type:application/json\nAuthorization:Bearer {{token}}'}
              onChange={(e: any) => editActive({ headers: bulkToPairs(e.target.value) })}
            />
          ) : (
            <>
              <div className="api-kv-row api-kv-head">
                <span /><span>名称</span><span>值</span><span />
              </div>
              {tab.headers.map((h: any, i: any) => (
                <div className="api-kv-row" key={i}>
                  <input type="checkbox" checked={h.enabled !== false} onChange={(e: any) => editActive({ headers: tab.headers.map((row: any, idx: any) => (idx === i ? { ...row, enabled: e.target.checked } : row)) })} />
                  <Input size="small" placeholder="请求头名称" value={h.key} onChange={(e: any) => editActive({ headers: tab.headers.map((row: any, idx: any) => (idx === i ? { ...row, key: e.target.value } : row)) })} />
                  <Input size="small" placeholder="值，支持 {{变量}}" value={h.value} onChange={(e: any) => editActive({ headers: tab.headers.map((row: any, idx: any) => (idx === i ? { ...row, value: e.target.value } : row)) })} />
                  <Button className="api-row-del" size="small" type="text" danger icon={<DeleteOutlined />} disabled={tab.headers.length === 1} onClick={() => editActive({ headers: tab.headers.filter((_: any, idx: any) => idx !== i) })} />
                </div>
              ))}
              <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => editActive({ headers: [...tab.headers, emptyHeader()] })}>添加请求头</Button>
            </>
          )}
        </div>
      ),
    },
    {
      key: 'body',
      label: '请求体',
      children: (
        <div>
          <div className="api-body-toolbar">
            <Segmented
              size="small"
              disabled={bodyDisabled}
              value={bodyMode}
              onChange={(v: any) => setBodyMode(String(v))}
              options={[
                { label: 'none', value: 'none' },
                { label: 'form-data', value: 'multipart' },
                { label: 'x-www-form-urlencoded', value: 'urlencoded' },
                { label: 'raw', value: 'raw' },
              ]}
            />
            {bodyMode === 'raw' && (
              <>
                <Segmented
                  size="small"
                  value={rawFormat}
                  onChange={(v: any) => editActive({ bodyType: String(v) })}
                  options={[{ label: 'JSON', value: 'json' }, { label: '文本', value: 'text' }, { label: 'XML', value: 'xml' }, { label: 'HTML', value: 'html' }]}
                />
                {rawFormat === 'json' && <Button size="small" onClick={() => editActive({ body: prettyBody(tab.body) })}>格式化</Button>}
              </>
            )}
            {bodyDisabled && <span className="muted">{tab.method} 请求不携带请求体</span>}
          </div>
          {!bodyDisabled && bodyMode === 'multipart' && renderMultipart()}
          {!bodyDisabled && bodyMode === 'urlencoded' && renderUrlencoded()}
          {!bodyDisabled && bodyMode === 'raw' && (
            <Input.TextArea
              className="api-body-textarea"
              value={tab.body}
              spellCheck={false}
              onChange={(e: any) => editActive({ body: e.target.value })}
              placeholder={rawFormat === 'json' ? '{"key": "value"}' : '请求体内容，支持 {{变量}}'}
            />
          )}
        </div>
      ),
    },
    {
      key: 'assertions',
      label: (
        <span className="api-tab-label-plain">
          断言
          {assertionCount > 0 ? <i className="api-dot-on" title={`已配置 ${assertionCount} 条断言`} /> : null}
        </span>
      ),
      children: (
        <div>
          <div className="api-kv-row api-kv-head api-assert-grid">
            <span /><span>断言类型</span><span>字段路径</span><span>匹配方式</span><span>期望值</span><span />
          </div>
          {tab.assertions.map((a: any, i: any) => (
            <div className="api-kv-row api-assert-grid" key={i}>
              <input type="checkbox" checked={a.enabled !== false} onChange={(e: any) => patchAssertion(i, { enabled: e.target.checked })} />
              <Select
                size="small"
                value={a.kind}
                popupMatchSelectWidth={false}
                onChange={(v: any) => patchAssertion(i, { kind: v })}
                options={[{ value: 'status', label: '状态码' }, { value: 'body', label: '响应字段' }, { value: 'body_text', label: '响应文本' }, { value: 'header', label: '响应头' }]}
              />
              <Input
                size="small"
                placeholder={a.kind === 'header' ? '响应头名称，如 s-n' : '如 data.id'}
                disabled={a.kind !== 'body' && a.kind !== 'header'}
                value={a.path ?? ''}
                onChange={(e: any) => patchAssertion(i, { path: e.target.value })}
              />
              <Select
                size="small"
                value={a.operator || 'equals'}
                popupMatchSelectWidth={false}
                onChange={(v: any) => patchAssertion(i, { operator: v })}
                options={OPERATOR_OPTIONS}
              />
              <Input
                size="small"
                placeholder={a.operator === 'exists' ? '匹配方式为「存在」时无需期望值' : '期望值，支持 {{变量}}'}
                disabled={a.operator === 'exists'}
                value={a.value ?? ''}
                onChange={(e: any) => patchAssertion(i, { value: e.target.value })}
              />
              <Button className="api-row-del" size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => editActive({ assertions: tab.assertions.filter((_: any, idx: any) => idx !== i) })} />
            </div>
          ))}
          <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => editActive({ assertions: [...tab.assertions, { kind: 'status', operator: 'equals', value: '200', enabled: true }] })}>添加断言</Button>
          {!tab.assertions.length && (
            <div className="api-kv-hint muted">未配置断言时仅做连通性验证；配置后发送将判定通过/失败，可另存为带断言的自动化资产</div>
          )}
        </div>
      ),
    },
            {
      key: 'scripts',
      label: '脚本',
      children: <PostmanScriptsPanel raw={tab.scripts} />,
    },
  ];
}
