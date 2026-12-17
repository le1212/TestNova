/** JSON 备份导出/恢复与 SQLite 备份文件管理。 */
import { http } from '../../../shared/api/client';

export function listBackupFiles() {
  return http.get('/settings/backups');
}

export function createBackupNow() {
  return http.post('/settings/backups/now', undefined, { timeout: 300000 });
}

export function downloadBackupFile(name: string) {
  return http.get(`/settings/backups/${name}`, { responseType: 'blob', timeout: 300000 });
}

export function deleteBackupFile(name: string) {
  return http.delete(`/settings/backups/${name}`);
}

export function exportJsonBackup() {
  return http.get('/settings/backup', { responseType: 'blob', timeout: 300000 });
}

export function restoreJsonBackup(form: FormData) {
  return http.post('/settings/restore', form, { timeout: 300000 });
}
