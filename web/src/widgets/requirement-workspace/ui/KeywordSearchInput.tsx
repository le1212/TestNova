/** 关键字搜索框：输入值本地维护 + 防抖上报，避免每次击键都重渲染整页与表格。 */
import { memo, useEffect, useRef, useState } from 'react';
import { Input } from 'antd';
import { SearchOutlined } from '@ant-design/icons';

interface KeywordSearchInputProps {
  value: string;
  placeholder: string;
  className?: string;
  /** 防抖间隔（ms）：敲字期间只在停顿后触发一次上层筛选 */
  delay?: number;
  onChange: (value: string) => void;
}

function KeywordSearchInput({ value, placeholder, className, delay = 250, onChange }: KeywordSearchInputProps) {
  const [text, setText] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 外部重置筛选（清除/切换文档）时同步回输入框
  useEffect(() => setText(value), [value]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const handleChange = (next: string) => {
    setText(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => onChange(next), delay);
  };

  return (
    <Input
      allowClear
      className={className}
      prefix={<SearchOutlined />}
      placeholder={placeholder}
      value={text}
      onChange={(event) => handleChange(event.target.value)}
    />
  );
}

export default memo(KeywordSearchInput);
