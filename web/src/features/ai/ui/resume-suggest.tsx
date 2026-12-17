/**
 * /resume 历史会话恢复弹层：与 / 技能联想同一交互形态（悬浮输入框上方、mousedown 防失焦），
 * 由 useSkillMention 的联想列表把 RESUME_SKILL 当作技能命中，选中后打开本面板，点击条目即进入对应会话。
 */

export const RESUME_SKILL = { id: -1, name: 'resume', description: '找回并进入历史对话' } as const;

/** 技能列表前插入 /resume 伪技能，让 / 联想能命中「恢复历史对话」入口 */
export function withResumeSkill<T extends { id: number }>(skills: T[]) {
  return [RESUME_SKILL, ...skills];
}

export interface ResumeTaskOption {
  id: number;
  title: string;
  status: string;
  timeText: string;
  /** 工作台当前打开的会话：面板内标注「当前会话」，再次点选不重复加载 */
  active?: boolean;
}

const STATUS_TEXT: Record<string, string> = { running: '进行中', completed: '已完成', failed: '失败', stopped: '已停止' };

export default function ResumeSuggest({ tasks, onPick }: { tasks: ResumeTaskOption[]; onPick: (id: number) => void }) {
  return (
    <div className="skill-suggest resume-suggest" role="listbox" aria-label="恢复历史对话">
      <div className="skill-suggest-head">恢复历史对话 · 点击条目进入</div>
      {tasks.length === 0 && <div className="resume-suggest-empty">当前项目暂无历史会话</div>}
      {tasks.map((task) => (
        <button
          key={task.id}
          type="button"
          className="skill-suggest-item"
          onMouseDown={(e) => {
            // 阻止输入框失焦，点选后可继续操作
            e.preventDefault();
            onPick(task.id);
          }}
        >
          <strong>{task.title}</strong>
          <span className="resume-suggest-meta">
            <i className={`resume-status ${task.status}`}>{STATUS_TEXT[task.status] || task.status}</i>
            {task.active && <i className="resume-status current">当前会话</i>}
            <span>{task.timeText}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
