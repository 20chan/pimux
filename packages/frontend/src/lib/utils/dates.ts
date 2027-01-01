export function formatDateShortTime(dateString: string): string {
  const date = new Date(dateString);

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');

  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

/** "2027-01-01 14:03:22": when an entry was written, in its tooltip. */
export function formatDateSeconds(dateString: string): string {
  const seconds = String(new Date(dateString).getSeconds()).padStart(2, '0');
  return `${formatDateShortTime(dateString)}:${seconds}`;
}

/** "14:03:22": an entry's time beside it; its tooltip has the date. */
export const formatClock = (dateString: string) =>
  formatDateSeconds(dateString).slice(11);

/** "15:48" today, "2026-12-14 15:48" before. */
export function formatTime(dateString: string, now = new Date()): string {
  const full = formatDateShortTime(dateString);
  return full.slice(0, 10) ===
    formatDateShortTime(now.toISOString()).slice(0, 10)
    ? full.slice(11)
    : full;
}

export function formatAgo(dateString: string, now = Date.now()): string {
  const seconds = Math.max(0, (now - new Date(dateString).getTime()) / 1000);
  if (seconds < 60) {
    return 'just now';
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ago`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h ago`;
  }
  return formatDateShortTime(dateString);
}

/** "now", "12m", "3h", "2d": an age that fits a narrow list. */
export function shortAgo(dateString: string, now = Date.now()): string {
  const seconds = Math.max(0, (now - new Date(dateString).getTime()) / 1000);
  if (seconds < 60) {
    return 'now';
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h`;
  }
  return `${Math.floor(seconds / 86400)}d`;
}

/** "45s", "12m", "3h 5m", "2d 4h" */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) {
    return `${s}s`;
  }
  const m = Math.floor(s / 60);
  if (m < 60) {
    return `${m}m`;
  }
  const h = Math.floor(m / 60);
  if (h < 24) {
    return `${h}h ${m % 60}m`;
  }
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
