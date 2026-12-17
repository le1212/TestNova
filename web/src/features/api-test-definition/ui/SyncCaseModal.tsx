/** 接口定义工作台：定义 → 用例同步确认（diff 表）。 */
import type { ApiDefinition } from './definitionTypes';
import { useState } from 'react';
import { App as AntApp, Modal } from 'antd';
import { syncDefinitionCase } from '../../../entities/api-test';
import { prettyJson } from './workbenchShared';
import { errorText } from '../../../shared/lib/errorText';

export interface SyncCaseModalProps {
  definition: ApiDefinition | null;
  caseRow: { id: number; name: string; method: string; headers: unknown; body: string; body_type: string } | null;
  onClose: () => void;
  onSynced: () => Promise<void> | void;
}

export function SyncCaseModal({ definition, caseRow, onClose, onSynced }: SyncCaseModalProps) {
  const { message } = AntApp.useApp();
  const [syncing, setSyncing] = useState(false);

  if (!definition || !caseRow) return null;
  const diffRows = [
    { label: '请求方法', def: definition.method, cur: caseRow.method },
    { label: '请求体类型', def: definition.body_type, cur: caseRow.body_type },
    { label: '请求头', def: prettyJson(definition.headers), cur: prettyJson(caseRow.headers) },
    { label: '请求体', def: definition.body || '（空）', cur: caseRow.body || '（空）' },
  ];

  const doSync = async () => {
    setSyncing(true);
    try {
      await syncDefinitionCase(definition.id, caseRow.id);
      message.success(`用例「${caseRow.name}」已与定义同步`);
      await onSynced();
    } catch (error: any) {
      message.error(errorText(error, '同步失败'));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Modal
      title={`同步定义到用例「${caseRow.name}」`}
      open
      onCancel={onClose}
      onOk={() => void doSync()}
      okText="确认同步"
      cancelText="取消"
      confirmLoading={syncing}
      width={680}
      destroyOnClose
    >
      <p className="api-def-sync-hint">
        以下字段将用定义当前内容覆盖用例；地址、名称与断言是用例自己的实例化资产，保留不动。
      </p>
      <table className="api-def-diff">
        <thead>
          <tr><th>字段</th><th>定义（覆盖后）</th><th>用例当前</th></tr>
        </thead>
        <tbody>
          {diffRows.map((row) => (
            <tr key={row.label}>
              <td className="api-def-diff-field">{row.label}</td>
              <td><pre className="api-def-diff-code">{row.def}</pre></td>
              <td><pre className="api-def-diff-code">{row.cur}</pre></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
