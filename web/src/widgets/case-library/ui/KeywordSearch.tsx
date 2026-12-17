/** 搜索框自带输入态与防抖：打字只重渲染这一个输入框，不牵动 50 行表格和模块树。 */
import { memo, useEffect, useRef, useState } from 'react';
import { Input } from 'antd';

export default memo(function KeywordSearch({ keyword, onCommit }: { keyword: string; onCommit: (value: string) => void }) {
  const [value, setValue] = useState(keyword);
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
  };
  useEffect(() => { setValue(keyword); }, [keyword]);
  useEffect(() => () => cancel(), []);
  return (
    <Input.Search
      className="cases-f-keyword"
      allowClear
      placeholder="搜索标题 / 步骤 / 预期"
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        setValue(next);
        cancel();
        timer.current = window.setTimeout(() => onCommit(next), 350);
      }}
      onSearch={(next) => {
        cancel();
        onCommit(next);
      }}
    />
  );
});
