export type Role = 'admin' | 'member';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** Logs in with a username and password (can change it in settings). */
  password: boolean;
  idle: IdleLimits;
}

/** When pi that a host daemon runs are stopped once idle, in minutes (0: never), and how many idle ones a machine keeps. */
export interface IdleLimits {
  /** After it was only started by opening its page. */
  warmMinutes: number;
  /** After it last did work. */
  idleMinutes: number;
  maxIdle: number;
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
