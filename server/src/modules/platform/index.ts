/**
 * Platform module public API: cross-cutting audit writes used by business modules,
 * AI tools and MCP adapters. The module owns no HTTP routes.
 */
export { logAudit, logAuditAsync } from './services/audit.js';
