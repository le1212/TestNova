/**
 * MCP Server 装配入口：注册全部工具域并导出路由。
 * 新增工具域时在 tools/ 下新建文件并在此追加一次 side-effect import 即可。
 */
import { mcpServerRouter } from './http.js';
import './tools/core.js';
import './tools/domain.js';
import './tools/capabilities.js';
import './tools/write.js';
import './tools/writeExecution.js';
import './tools/writeProject.js';
import './tools/operations.js';
import './tools/performance.js';
import './tools/destructive.js';
import './tools/admin.js';

export default mcpServerRouter;
