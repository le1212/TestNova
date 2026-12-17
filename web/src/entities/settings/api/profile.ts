/** 个人资料与密码。 */
import { http } from '../../../shared/api/client';

export function getProfile() {
  return http.get('/settings/profile');
}

export function updateProfile(payload: Record<string, unknown>) {
  return http.put('/settings/profile', payload);
}

export function changePassword(payload: Record<string, unknown>) {
  return http.put('/settings/profile/password', payload);
}
