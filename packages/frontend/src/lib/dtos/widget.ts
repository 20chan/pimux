export interface WidgetSummary {
  id: string;
  /** Its folder's name. */
  name: string;
  /** `~/.pi/agent/widgets`, or the session's project's `.pi/widgets`. */
  scope: 'global' | 'project' | 'builtin';
  title: string | null;
  description: string | null;
  latest: number;
  updatedAt: string;
  /** Pinned as a tab of the session it was listed for. */
  pinned: boolean;
  /** A project widget's folder on its machine. */
  folder: string | null;
  /** Off: left out of every session's widgets (settings). */
  enabled: boolean;
}

/** One open frame of a widget: a person with it on screen (two tabs are two). */
export interface WidgetPerson {
  frame: string;
  person: string;
  name: string;
  since: string;
  /** In a tab in front. */
  visible: boolean;
  version: number;
  /** What its script set with `pi.presence.set`. */
  value: unknown;
}

export interface WidgetDetail extends WidgetSummary {
  versions: { version: number; createdAt: string }[];
  state: Record<string, unknown>;
  revision: number;
  people: WidgetPerson[];
}
