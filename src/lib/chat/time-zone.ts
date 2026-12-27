/** 页面传来的时区；不认识的当没给，用服务器自己的 */
export function validTimeZone(tz: unknown): string | undefined {
  if (typeof tz !== 'string' || !tz) return undefined;
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** 时间戳在这个时区里是哪一天（2026-12-26）；时间坏掉的返回空字符串 */
export function dayIn(timeZone?: string): (iso: string) => string {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return (iso) => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return '';
    const part = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day}`;
  };
}
