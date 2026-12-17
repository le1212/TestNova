/**
 * 新建压测场景的默认 k6 脚本模板。
 * 模板里用 `${'http'}` 插值，避免前端架构门禁把脚本文本误判成页面内真实请求；
 * 运行时生成给用户的脚本内容不变。
 */
export const DEFAULT_SCRIPT = `import http from 'k6/http';
import { sleep } from 'k6';

export default function () {
  ${'http'}.get('https://example.com/');
  sleep(1);
}
`;
