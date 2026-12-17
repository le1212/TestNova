/** 版本用例集挑选：通用用例库挑选抽屉的版本配置（目标集合 = 已在本版本的用例）。 */
import { App as AntApp } from 'antd';
import { addCasesToVersion } from '../api/pickerClient';
import { errorText } from '../../../shared/lib/errorText';
import { syncNote } from '../../../shared/lib/versionSync';
import CaseLibraryPicker from './CaseLibraryPicker';

type Props = {
  open: boolean;
  projectId?: number;
  versionId: number;
  modules: any[];
  endpoints: Array<{ id: number; name: string }>;
  inVersionIds: number[];
  onClose: () => void;
  onAdded: () => void | Promise<void>;
};

export default function VersionCasePicker({ open, projectId, versionId, modules, endpoints, inVersionIds, onClose, onAdded }: Props) {
  const { message } = AntApp.useApp();

  const addCases = async (caseIds: number[]) => {
    let added = 0;
    let sync: any;
    try {
      const data = await addCasesToVersion(versionId, caseIds);
      added = data.added;
      sync = data.sync;
    } catch (error: any) {
      message.error(errorText(error, '加入用例失败'));
      throw error;
    }
    message.success(`已加入 ${added} 条用例${syncNote(sync)}`);
    try {
      await onAdded();
    } catch {
      message.warning('用例已加入，但页面刷新失败，请手动刷新');
    }
  };

  return (
    <CaseLibraryPicker
      open={open}
      projectId={projectId}
      modules={modules}
      endpoints={endpoints}
      title="从用例库加入用例"
      targetIds={inVersionIds}
      targetTag="已加入"
      verb="加入"
      targetSummaryLabel="已在本版本"
      showTargetLabel="显示已加入"
      emptyAddableText="没有可加入的新用例（可能都已加入本版本）"
      submitLabel={(count, mode) => (mode === 'all' ? `加入全部匹配的 ${count} 条` : `加入选中的 ${count} 条`)}
      onSubmit={(ids) => addCases(ids)}
      onClose={onClose}
    />
  );
}
