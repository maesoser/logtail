export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

export function formatRetention(oldest: string | null, newest: string | null): string | null {
  if (!oldest || !newest) return null;
  const diffMs = new Date(newest).getTime() - new Date(oldest).getTime();
  if (diffMs <= 0) return null;
  const diffMins = diffMs / 60000;
  if (diffMins < 60) return `${Math.round(diffMins)} min stored`;
  const diffHours = diffMins / 60;
  if (diffHours < 24) return `${Math.round(diffHours)} hr stored`;
  const diffDays = diffHours / 24;
  return `${diffDays.toFixed(1)} days stored`;
}
