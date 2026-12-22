import type { SessionState } from '../dtos/index.ts';
import { untag } from '../taggedPrompt.ts';
import { shortPath } from './paths.ts';

export const sessionLabel = (s: Pick<SessionState, 'name' | 'title' | 'cwd'>) =>
  s.name ?? (s.title ? untag(s.title) : null) ?? shortPath(s.cwd);
