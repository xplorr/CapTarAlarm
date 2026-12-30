// Pure calculations: no I/O, all values in watt
export const DEFAULTS = { mode: "month", multiple: true, min: 2500, injection: false, upper: 1500, lower: 0, interval: 5 };
const FLOOR = 2500; // Fluvius minimum per month

// Meter time "2026-12-23T14:56:36" -> quarter id and seconds elapsed in it
export function quarterOf(time) {
  const minute = Number(time.slice(14, 16));
  return { id: `${time.slice(0, 14)}${Math.floor(minute / 15)}`, elapsed: (minute % 15) * 60 + Number(time.slice(17, 19)) };
}

// Energy already used this quarter + current import power for the remaining time
export function forecastQuarter(usedWh, powerW, elapsed) {
  return Math.round((usedWh + Math.max(powerW, 0) * (900 - elapsed) / 3600) * 4);
}

// Closed month peaks from 0-0:98.1.0 -> sum of the latest (max) 11, each at least 2500 W
export function history11(telegram) {
  const line = telegram.match(/0-0:98\.1\.0\(.*/)?.[0];
  if (!line) return null;
  const months = [...line.matchAll(/\((\d{12})[SW]\)\(\d{12}[SW]\)\((\d+\.\d+)\*kW\)/g)]
    .map((m) => ({ closed: m[1], w: Number(m[2]) * 1000 }))
    .filter((m) => m.w > 0)
    .sort((a, b) => a.closed.localeCompare(b.closed))
    .slice(-11);
  return { sum: months.reduce((s, m) => s + Math.max(m.w, FLOOR), 0), count: months.length, latest: months.at(-1)?.closed ?? null };
}

export const average12 = (history, peakW) =>
  Math.round((history.sum + Math.max(peakW, FLOOR)) / (history.count + 1));
