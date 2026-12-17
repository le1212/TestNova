/** 接口测试：页面组合 hook（集合 / 发送 / 渲染派生值）。 */
import { copyText as copyToClipboard } from '../../../shared/lib/clipboard';
import { bodyModeOf, rawFormatOf } from './apiTestShared';
import type { AssertionItem, SendResponse } from './apiTestShared';
import { useApiTestCollection } from './useApiTestCollection';
import { useApiTestSend } from './useApiTestSend';

export function useApiTestPage() {
  const collection = useApiTestCollection();
  const send = useApiTestSend(collection);
  const merged = { ...collection, ...send };
  const { tab, editActive, message } = merged;

  /* ---------- 渲染数据 ---------- */

  const copyText = async (text: string) => {
    try {
      await copyToClipboard(text);
      message.success('已复制到剪贴板');
    } catch {
      message.error('复制失败');
    }
  };

  const downloadResponse = (resp: SendResponse) => {
    const blob = new Blob([resp.body_text || ''], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `response-${resp.status || 'unknown'}-${Date.now()}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const bodyMode = bodyModeOf(tab.bodyType);
  const rawFormat = rawFormatOf(tab.bodyType);
  const bodyDisabled = tab.method === 'GET' || tab.method === 'HEAD';
  const paramCount = tab.params.filter((p) => p.key.trim() && p.enabled !== false).length;
  const headerCount = tab.headers.filter((h) => h.key.trim() && h.enabled !== false).length;
  const assertionCount = tab.assertions.filter((a) => a.enabled !== false).length;
  const respView = tab.historyView?.resp ?? tab.response;
  const assertionDetails = respView?.assertions || [];
  const passedAssertions = assertionDetails.filter((a) => a.passed).length;

  const setBodyMode = (mode: string) => {
    editActive({ bodyType: mode === 'raw' ? rawFormat : mode === 'urlencoded' ? 'form' : mode });
  };

  const patchAssertion = (i: number, patch: Partial<AssertionItem>) => {
    editActive({ assertions: tab.assertions.map((row, idx) => (idx === i ? { ...row, ...patch } : row)) });
  };


  return { ...merged, copyText, downloadResponse, bodyMode, rawFormat, bodyDisabled, paramCount, headerCount, assertionCount, respView, assertionDetails, passedAssertions, setBodyMode, patchAssertion };
}
