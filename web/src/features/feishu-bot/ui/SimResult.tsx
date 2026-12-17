/** 飞书模拟提问结果卡片：状态色条、项目、调试信息与回复正文。 */
import { Tag } from 'antd';
import { MESSAGE_STATUS, SIM_TONE } from '../config/labels';

export default function SimResult({ result }: { result: any }) {
  const meta = MESSAGE_STATUS[result.status] || { label: result.status, color: 'default' };
  const reply = String(result.reply || '');
  return (
    <div className={`bot-sim-result ${SIM_TONE[result.status] || 'is-warn'}`}>
      <div className="bot-sim-head">
        <Tag color={meta.color}>{meta.label}</Tag>
        <span className="bot-sim-scope">{result.project_name || '未绑定项目'}</span>
        <span className="bot-sim-debug" title={result.detail}>{result.detail}</span>
      </div>
      {reply ? (
        // 空行折叠成 5px 段落间隔：保持分段可读的同时不再整行整行地撑高度
        <div className="bot-sim-reply">
          {reply.split('\n').map((line, index) => (
            line.trim() ? <div key={index}>{line}</div> : <div key={index} className="is-gap" />
          ))}
        </div>
      ) : (
        <div className="bot-sim-reply muted">（无回复内容）</div>
      )}
    </div>
  );
}
