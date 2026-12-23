import type { AuthConfig, IdleLimits, Me, Usage } from '../dtos';
import { api } from './http';

export const fetchMe = () => api<Me>('/api/me');

export const fetchUsage = () => api<Usage>('/api/me/usage');

export const fetchAuthConfig = () => api<AuthConfig>('/api/auth/config');

/** Not api(): a wrong password is a 401 here, which must not bounce to the login page. */
export async function passwordLogin(username: string, password: string) {
  const resp = await fetch('/api/auth/password', {
    method: 'POST',
    headers: { 'X-Requested-With': 'agg', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => null);
    throw new Error(
      resp.status === 429
        ? 'too many attempts, wait a minute'
        : (body?.error ?? `${resp.status} ${resp.statusText}`),
    );
  }
}

export const changePassword = (current: string, next: string) =>
  api<void>('/api/me/password', { method: 'PUT', body: { current, next } });

export const setIdleLimits = (limits: IdleLimits) =>
  api<void>('/api/me/idle', { method: 'PUT', body: limits });

export async function logout() {
  await api<void>('/api/auth/logout', { method: 'POST' });
  navigator.serviceWorker?.controller?.postMessage('clear');
  await caches?.delete('agg-v1');
}
