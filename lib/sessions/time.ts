/** "just now", "5 min ago", "3 days ago", "last month": how long since a moment, for lists. */
export function timeAgo(iso: string) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) {
    return 'just now';
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ago`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)} h ago`;
  }
  const days = Math.floor(seconds / 86400);
  if (days === 1) {
    return 'yesterday';
  }
  if (days < 30) {
    return `${days} days ago`;
  }
  return days < 60
    ? 'last month'
    : new Date(iso).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      });
}

/** The heading a moment is listed under, newest first: "Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older". */
export function recencyGroup(iso: string) {
  const now = new Date();
  const time = new Date(iso).getTime();
  const midnight = (daysAgo: number) =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - daysAgo,
    ).getTime();
  if (time >= midnight(0)) {
    return 'Today';
  }
  if (time >= midnight(1)) {
    return 'Yesterday';
  }
  if (time >= midnight(7)) {
    return 'Previous 7 days';
  }
  return time >= midnight(30) ? 'Previous 30 days' : 'Older';
}

/** "now", "5m", "3h", "2d", "4w": the compact age shown beside a session in the sidebar. */
export function shortTimeAgo(iso: string) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(iso).getTime()) / 60_000),
  );
  if (minutes < 1) {
    return 'now';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  if (minutes < 1440) {
    return `${Math.floor(minutes / 60)}h`;
  }
  const days = Math.floor(minutes / 1440);
  return days < 7 ? `${days}d` : `${Math.floor(days / 7)}w`;
}
