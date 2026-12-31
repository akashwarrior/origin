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

export function currentMinute() {
  return Math.floor(Date.now() / 60_000) * 60_000;
}

export function sessionGrouper(now: number, timeZone: string) {
  let calendar: Intl.DateTimeFormat;
  try {
    calendar = new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    calendar = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' });
  }

  // Compare calendar dates, including days with a daylight saving change.
  function day(timestamp: number) {
    const { year, month, day } = Object.fromEntries(
      calendar
        .formatToParts(timestamp)
        .map(part => [part.type, Number(part.value)]),
    );
    return Date.UTC(year, month - 1, day) / 86_400_000;
  }

  const today = day(now);
  return (iso: string) => {
    const days = today - day(Date.parse(iso));
    if (days <= 0) {
      return 'Today';
    }
    if (days === 1) {
      return 'Yesterday';
    }
    if (days < 7) {
      return 'Previous 7 days';
    }
    return days < 30 ? 'Previous 30 days' : 'Older';
  };
}

export function shortTimeAgo(iso: string, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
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
