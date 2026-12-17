import { useMemo, useState } from 'react';

export interface SkillOption {
  id: number;
  name: string;
  description?: string;
}

interface SlashState {
  token: string;
  caret: number;
}

/**
 * / 技能联想：监听输入值与光标，/ 后的词作为过滤令牌；
 * apply 用「/完整名称 」替换正在输入的令牌并返回新值（受控输入由调用方写回）。
 */
export function useSkillMention(value: string, skills: SkillOption[]) {
  const [slash, setSlash] = useState<SlashState | null>(null);

  const matches = useMemo(() => {
    if (!slash) return [];
    const kw = slash.token.toLowerCase();
    return skills
      .filter((skill) => skill.name.toLowerCase().includes(kw) || (skill.description || '').toLowerCase().includes(kw))
      .slice(0, 6);
  }, [skills, slash]);

  const sync = (el: HTMLTextAreaElement) => {
    const caret = el.selectionStart ?? el.value.length;
    const m = el.value.slice(0, caret).match(/(^|\s)\/([\w\u4e00-\u9fa5-]*)$/);
    setSlash(m ? { token: m[2], caret } : null);
  };
  const close = () => setSlash(null);
  const apply = (name: string) => {
    if (!slash) return value;
    const start = Math.max(0, slash.caret - slash.token.length - 1);
    setSlash(null);
    return `${value.slice(0, start)}/${name} ${value.slice(slash.caret)}`;
  };
  // 选中后不留令牌的动作（如 /resume 打开会话面板）用：把正在输入的 / 令牌整体摘除
  const remove = () => {
    if (!slash) return value;
    const start = Math.max(0, slash.caret - slash.token.length - 1);
    setSlash(null);
    return `${value.slice(0, start)}${value.slice(slash.caret)}`;
  };

  return { matches, open: Boolean(slash), sync, close, apply, remove };
}

interface SkillSuggestProps {
  matches: SkillOption[];
  onPick: (name: string) => void;
}

/** / 技能联想弹层：渲染在输入框上方（.chat-input-shell 内），点选引用 */
export default function SkillSuggest({ matches, onPick }: SkillSuggestProps) {
  if (!matches.length) return null;
  return (
    <div className="skill-suggest" role="listbox" aria-label="技能联想">
      <div className="skill-suggest-head">引用技能</div>
      {matches.map((skill) => (
        <button
          key={skill.id}
          type="button"
          className="skill-suggest-item"
          onMouseDown={(e) => {
            // 阻止输入框失焦，点选后可继续输入
            e.preventDefault();
            onPick(skill.name);
          }}
        >
          <strong>/{skill.name}</strong>
          {skill.description && <span>{skill.description}</span>}
        </button>
      ))}
    </div>
  );
}
