/**
 * Organizations module public API: organization use-case services and the user reads
 * consumed by adapters/other modules; HTTP routes are assembled by the composition root.
 */
export { findActiveUserById, findUserDisplayName, findUserStatus } from './repositories/organizations.js';
