import type { Role } from './me';

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  kind: 'password' | 'oauth' | 'dev';
  role: Role;
  /** Why the role can't be changed here: the AUTH_USERNAME account, or OAUTH_ROLE_CLAIM. */
  roleSource: 'env' | 'claim' | null;
  disabled: boolean;
  self: boolean;
  createdAt: string;
  /** Its database and files on the server's disk. */
  bytes: number;
}
