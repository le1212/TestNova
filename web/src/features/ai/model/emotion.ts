/** AI 对话流的头像表情规则：流式待出词用思考球，报错用出错球，以问句结尾视为向用户澄清，其余为完成球。 */
import { GROK_EMOTION } from '../../../shared/ui';

export function assistantBallEmotion(pending: boolean, content: string): string {
  if (pending) return GROK_EMOTION.thinking;
  if (content.startsWith('⚠️')) return GROK_EMOTION.error;
  if (/[?？]\s*$/.test(content.trimEnd())) return GROK_EMOTION.confused;
  return GROK_EMOTION.done;
}
