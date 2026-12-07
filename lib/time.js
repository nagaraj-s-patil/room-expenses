'use strict';
// Date/time helpers that work in the group's time zone (default Asia/Kolkata), independent of server or browser zone.

function wall(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second };
}

/** Offset (local - UTC) in ms for an instant. */
function offsetMs(ms, tz) {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}

const pad = n => String(n).padStart(2, '0');

/** epoch ms -> "YYYY-MM-DDTHH:mm" in tz (the format of <input type="datetime-local">). */
function toLocalInput(ms, tz) {
  const w = wall(ms, tz);
  return `${w.y}-${pad(w.mo)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}`;
}

/** "YYYY-MM-DDTHH:mm" in tz -> epoch ms, or null if not a real date/time. */
function zonedToEpoch(str, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(str));
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return toLocalInput(t, tz) === str ? t : null; // rejects 31-Feb, 25:00 and non-existent DST times
}

function validZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

module.exports = { toLocalInput, zonedToEpoch, validZone };
