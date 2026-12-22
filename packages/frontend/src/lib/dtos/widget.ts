export interface WidgetSummary {
  id: string;
  /** Its folder's name. */
  name: string;
  /** `~/.pi/agent/widgets`, or the session's project's `.pi/widgets`. */
  scope: 'global' | 'project';
  title: string | null;
  description: string | null;
  latest: number;
  updatedAt: string;
  /** Pinned as a tab of the session it was listed for. */
  pinned: boolean;
}

export interface WidgetDetail extends WidgetSummary {
  versions: { version: number; createdAt: string }[];
  state: Record<string, unknown>;
  revision: number;
}
