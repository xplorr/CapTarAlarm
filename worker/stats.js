// The service's own usage counters. Days follow UTC, like Cloudflare's daily limits.
const KEYS = ["doRequests", "writes", "gbs", "logs", "sent", "received", "p1", "p1Failed", "push", "pushFailed"];
const blank = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const utcDay = () => new Date().toISOString().slice(0, 10);

export const newStats = () => ({ day: utcDay(), today: blank(), total: blank(), startedAt: null, stoppedAt: null });

export function roll(stats) {
  if (stats.day !== utcDay()) Object.assign(stats, { day: utcDay(), today: blank() });
  return stats;
}

export function add(stats, key, n = 1) {
  roll(stats);
  stats.today[key] += n;
  stats.total[key] += n;
}

export function reset(stats) {
  Object.assign(stats, { total: blank(), startedAt: Date.now(), stoppedAt: null });
}

// fetch that counts URL, header and body bytes (not TLS or headers added by Cloudflare)
export const countedFetch = (stats) => async (url, init = {}) => {
  const size = (headers) => [...new Headers(headers)].reduce((s, [k, v]) => s + k.length + v.length + 4, 0);
  const body = init.body ? new TextEncoder().encode(String(init.body)).length : 0;
  add(stats, "sent", url.length + size(init.headers) + body);
  const response = await fetch(url, init);
  add(stats, "received", size(response.headers) + (await response.clone().arrayBuffer()).byteLength);
  return response;
};
