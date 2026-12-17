/**
 * MCP 测试夹具引导：必须是测试文件的第一个 import。
 * 在任何 src 模块加载前把数据目录重定向到一次性临时目录，
 * 使 connection.ts 打开的全局 db 单例落在隔离库上（而非真实 data/tcm.db）。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TCM_DATA_DIR = mkdtempSync(join(tmpdir(), 'tcm-mcp-data-'));
