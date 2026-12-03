// Local-time helpers for scheduled posts: the client's offset from UTC, sent with
// each new post, and the labels the dialog and the pill show for a due time.

/** The client's local time minus UTC, in minutes (UTC+09:00 is 540), as `scheduledPostCreate` takes it. */
export function localUtcOffsetMinutes(): number {
  // getTimezoneOffset is UTC minus local time, hence the sign flip.
  return -new Date().getTimezoneOffset();
}

/** Whether two times fall on the same local calendar day. */
function isSameLocalDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/**
 * A due time in the client's local time, written in `locale`: the clock alone for today,
 * such as "15:00", and with the date otherwise, such as "Dec 4, 09:00". Empty for a time
 * that cannot be read.
 */
export function dueLabelOf(isoTime: string | null | undefined, locale: string): string {
  const time = new Date(isoTime ?? '');
  if (Number.isNaN(time.getTime())) {
    return '';
  }

  return (
    isSameLocalDay(time, new Date()) ?
    time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) :
    time.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  );
}
