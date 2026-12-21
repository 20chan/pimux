export type Role = 'admin' | 'member';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** Logs in with a username and password (can change it in settings). */
  password: boolean;
}

export interface AuthConfig {
  oidc: boolean;
  password: boolean;
  dev: boolean;
  /** Public origin from BASE_URL; null = use location.origin. */
  baseUrl: string | null;
}

export interface Usage {
  hosts: {
    id: string;
    name: string;
    revoked: boolean;
    sessions: number;
    bytes: number;
  }[];
  /** The account's database and files on disk: more than the hosts' sum (indexes). */
  total: number;
}
