/** 字母头像：取显示名首字，按名字哈希从固定色板选底色——零上传管线的身份识别方案。 */
import type { CSSProperties } from 'react';

const PALETTE: Array<[string, string]> = [
  ['#e8efff', '#2b5bd7'],
  ['#e6f7ed', '#1f8a4c'],
  ['#fff1e0', '#c26a00'],
  ['#f3e9ff', '#7a3fd1'],
  ['#e0f4f7', '#0e7f93'],
  ['#ffe9ec', '#c73f56'],
];

export function UserAvatar({ name, size = 28, style }: { name?: string; size?: number; style?: CSSProperties }) {
  const text = String(name || '').trim() || 'U';
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  const [bg, fg] = PALETTE[hash % PALETTE.length];
  return (
    <span
      aria-hidden="true"
      style={{
        flex: 'none',
        width: size,
        height: size,
        borderRadius: '50%',
        background: bg,
        color: fg,
        fontSize: Math.round(size * 0.44),
        fontWeight: 600,
        lineHeight: 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        userSelect: 'none',
        ...style,
      }}
    >
      {text.slice(0, 1).toUpperCase()}
    </span>
  );
}
