import { DurableObject } from "cloudflare:workers";
import { sendPush } from "./fcm.js";
import { DEFAULTS, quarterOf, forecastQuarter, history11, average12 } from "./alarm.js";
import { newStats, roll, add, reset, countedFetch } from "./stats.js";
import { appFile } from "./app.js";
import { page, serviceWorker } from "./page.js";

// Secrets (set in the dashboard): P1_TOKEN, P1_PROXY_SECRET, CONTROL_KEY, FCM_SERVICE_ACCOUNT

// Belgian notation: 3.512,167
const be = (n) => n?.toLocaleString("nl-BE") ?? "?";

function hint(status) {
  if (status === 401) return "P1 rejected the token: check P1_TOKEN";
  if (status === 403) return "Blocked by Cloudflare on the proxy zone: check P1_PROXY_SECRET, WAF rule, Bot Fight Mode";
  if (status === 521 || status === 522 || status === 523) return "Cloudflare cannot reach your router: check public IP, port forward and DNS record";
  if (status === 525 || status === 526) return "TLS to P1 failed: SSL mode must be Full, not Full (strict)";
  if (status === 431) return "P1 received too many headers: check the Request Header Transform Rule";
  return "See body";
}

async function readP1(env, timeoutMs = 4000, fetcher = fetch) {
  const started = Date.now();
  try {
    const response = await fetcher(env.P1_URL, {
      headers: {
        "Authorization": `Bearer ${env.P1_TOKEN}`,
        "X-Api-Version": "2",
        "x-p1-secret": env.P1_PROXY_SECRET,
      },
      cache: "no-store",
      redirect: "manual", // never forward the secrets elsewhere
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    const ms = Date.now() - started;
    if (!response.ok) {
      return { ok: false, status: response.status, ms, hint: hint(response.status), body: text.slice(0, 200) };
    }
    const data = JSON.parse(text);
    return {
      ok: true,
      ms,
      meterTime: data.timestamp ?? null,
      power_w: data.power_w ?? null,
      average_power_15m_w: data.average_power_15m_w ?? null,
      monthly_power_peak_w: data.monthly_power_peak_w ?? null,
      energy_import_kwh: data.energy_import_kwh ?? null,
    };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, error: `${error.name}: ${error.message}` };
  }
}

function log(result) {
  const entry = { event: "p1_reading", ...result };
  if (result.ok) console.log(entry);
  else console.error(entry);
}

export class P1Poller extends DurableObject {
  last = null;
  history = null; // pre-calculated 11 closed months
  historyAt = 0;
  average = { key: null, value: null };
  failures = 0;
  stats = newStats();
  savedAt = 0;
  alarmAt = 0;

  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.stats = roll((await ctx.storage.get("stats")) ?? newStats());
      this.history = (await ctx.storage.get("history")) ?? null;
    });
  }

  // Storage writes go through here so they are counted
  async write(method, ...args) {
    add(this.stats, "writes");
    return this.ctx.storage[method](...args);
  }

  async saveStats() {
    this.savedAt = Date.now();
    await this.write("put", "stats", this.stats);
  }

  async start() {
    add(this.stats, "doRequests");
    if ((await this.ctx.storage.getAlarm()) === null) reset(this.stats);
    this.historyAt = 0;
    if (this.history) this.history.month = null; // fetch again
    this.alarmAt = 0;
    await this.write("setAlarm", Date.now() + 100);
    await this.saveStats();
    return { ok: true };
  }

  async stop() {
    add(this.stats, "doRequests");
    if ((await this.ctx.storage.getAlarm()) !== null) this.stats.stoppedAt = Date.now();
    await this.write("deleteAlarm");
    await this.saveStats();
    return { ok: true };
  }

  async settings() {
    return { ...DEFAULTS, ...(await this.ctx.storage.get("settings")) };
  }

  async saveSettings(input) {
    const settings = {
      mode: input.mode === "rolling" ? "rolling" : "month",
      min: Number(input.min),
      multiple: input.multiple !== false,
      interval: Number(input.interval),
      injection: input.injection === true,
      upper: Number(input.upper),
      lower: String(input.lower ?? "").trim() === "" ? null : Number(input.lower), // empty = no end alarm
    };
    if (!(settings.interval >= 2 && settings.interval <= 60)) return { ok: false, error: "Polling interval must be 2 to 60 seconds" };
    if (![settings.min, settings.upper, settings.lower ?? 0].every(Number.isFinite) || (settings.lower !== null && settings.lower >= settings.upper)) {
      return { ok: false, error: "Use numbers, with the lower threshold below the upper threshold" };
    }
    await this.write("put", "settings", settings);
    // New settings may alarm again
    await this.write("delete", ["captarSent", "injectionHigh"]);
    return { ok: true, settings };
  }

  async registerPhone(fid) {
    await this.write("put", "fid", fid);
    return { ok: true, message: "Phone registered" };
  }

  async push(title, body, tag = "test") {
    const fid = await this.ctx.storage.get("fid");
    if (!fid) return { ok: false, error: "No phone registered" };
    const result = await sendPush(this.env, fid, { title, body, tag }, countedFetch(this.stats));
    add(this.stats, "push");
    add(this.stats, "logs");
    if (!result.ok) add(this.stats, "pushFailed");
    if (result.ok) console.log({ event: "push_sent", title });
    else console.error({ event: "push_failed", ...result });
    return result;
  }

  // Called by the /push-test route
  async test() {
    add(this.stats, "doRequests");
    return this.push("CapTar Alarm test", "Firebase works");
  }

  async status() {
    add(this.stats, "doRequests");
    return {
      stats: roll(this.stats),
      running: (await this.ctx.storage.getAlarm()) !== null,
      phoneRegistered: Boolean(await this.ctx.storage.get("fid")),
      settings: await this.settings(),
      history: this.history,
      last: this.last,
    };
  }

  // Closed months only change at a new month: fetch at service start and then monthly
  async loadHistory(meterTime) {
    const month = meterTime.slice(0, 7);
    if (this.history?.month === month || Date.now() - this.historyAt < 60000) return;
    this.historyAt = Date.now();
    try {
      const response = await countedFetch(this.stats)(this.env.P1_URL.replace("/api/measurement", "/api/telegram"), {
        headers: {
          "Authorization": `Bearer ${this.env.P1_TOKEN}`,
          "X-Api-Version": "2",
          "x-p1-secret": this.env.P1_PROXY_SECRET,
        },
        redirect: "manual",
        signal: AbortSignal.timeout(4000),
      });
      const history = response.ok ? history11(await response.text()) : null;
      if (history) {
        // Just after midnight on the 1st the meter may not have closed the old month yet
        const complete = history.latest?.startsWith(month.slice(2).replace("-", "")) || meterTime.slice(8, 16) >= "01T00:15";
        this.history = { ...history, month: complete ? month : null };
        await this.write("put", "history", this.history);
      }
      console.log({ event: "history", status: response.status, ...history });
    } catch (error) {
      console.error({ event: "history_failed", error: error.message });
    }
  }

  async alarm() {
    const ms = (await this.settings()).interval * 1000;
    await this.write("setAlarm", Date.now() + ms);
    this.stats.startedAt ??= Date.now();
    add(this.stats, "doRequests");
    add(this.stats, "logs", 2);
    // 128 MB stays in memory between polls, at most about 10 s of idle time
    if (this.alarmAt) add(this.stats, "gbs", 0.128 * Math.min((Date.now() - this.alarmAt) / 1000, 10));
    this.alarmAt = Date.now();
    if (Date.now() - this.savedAt > 60000) await this.saveStats();

    const reading = await readP1(this.env, Math.min(4000, ms - 500), countedFetch(this.stats));
    add(this.stats, "p1");
    if (!reading.ok) add(this.stats, "p1Failed");
    if (!reading.ok) {
      log(reading);
      // One warning after about a minute without data
      if (++this.failures === Math.ceil(60000 / ms)) {
        await this.push("P1 unreachable", reading.hint ?? reading.error, "error");
      }
      return;
    }
    this.failures = 0;
    await this.loadHistory(reading.meterTime);
    await this.evaluate(reading);
  }

  async evaluate(r) {
    const settings = await this.settings();
    const peak = r.monthly_power_peak_w ?? 0;
    const history = this.history ?? { sum: 0, count: 0 };

    // Recalculated only when the month peak or the history changes
    const key = `${peak}:${history.sum}:${history.count}`;
    if (this.average.key !== key) this.average = { key, value: average12(history, peak) };

    // Remember the energy counter at the start of each quarter
    const { id, elapsed } = quarterOf(r.meterTime);
    let start = await this.ctx.storage.get("quarter");
    if (start?.id !== id) {
      // Too late in the quarter means the start value is unknown
      start = { id, kwh: elapsed <= 15 ? r.energy_import_kwh : null };
      await this.write("put", "quarter", start);
    }
    const forecast = start.kwh === null ? null
      : forecastQuarter((r.energy_import_kwh - start.kwh) * 1000, r.power_w, elapsed);

    const rolling = settings.mode === "rolling";
    const threshold = Math.max(settings.min, rolling ? this.average.value : peak);
    const forecast12 = rolling && forecast !== null ? average12(history, Math.max(peak, forecast)) : null;

    const info = [
      `Current power: ${be(r.power_w)} W`,
      `Quarter average: ${be(r.average_power_15m_w)} W`,
      `Quarter forecast: ${forecast === null ? "from next quarter" : be(forecast) + " W"}`,
      `Month peak: ${be(peak)} W`,
      `12-month average: ${this.history ? be(this.average.value) + " W" : "history unavailable"}`,
      ...(forecast12 === null ? [] : [`12-month forecast: ${be(forecast12)} W`]),
    ];
    this.last = { time: r.meterTime, threshold, forecast, info };
    console.log({ event: "p1_reading", ...r, forecast, threshold });

    // CapTar: alarm when the forecast reaches the threshold. Re-arms at every new quarter, and
    // also when the forecast drops below it if multiple alarms are allowed. Marked only if the push succeeded
    if (forecast !== null) {
      const alarmed = (await this.ctx.storage.get("captarSent")) === id;
      if (forecast >= threshold && !alarmed) {
        const sent = await this.push(`Captar Alarm: ${be(forecast)} W · Threshold ${be(threshold)} W`,
          [`Threshold: ${be(threshold)} W`, ...info].join("\n"), "captar");
        if (sent.ok) await this.write("put", "captarSent", id);
      } else if (settings.multiple && forecast < threshold && alarmed) {
        await this.write("put", "captarSent", null);
      }
    }

    if (!settings.injection) return;
    const injected = -r.power_w;
    const high = Boolean(await this.ctx.storage.get("injectionHigh"));
    // Without a lower threshold, re-arm below 0, or below the upper threshold if that is negative
    const rearm = settings.lower ?? Math.min(settings.upper, 0);
    const flow = injected >= 0 ? `Export ${be(injected)} W` : `Import ${be(-injected)} W`;
    if (!high && injected > settings.upper) {
      const sent = await this.push(`Injection Alarm: ${flow} · Threshold ${be(settings.upper)} W`, info.join("\n"), "injection");
      if (sent.ok) await this.write("put", "injectionHigh", true);
    } else if (high && injected < rearm) {
      // Empty lower threshold: re-arm without a notification
      if (settings.lower === null) return this.write("put", "injectionHigh", false);
      const sent = await this.push(`Injection Alarm: ${flow} · Threshold ${be(settings.lower)} W`, info.join("\n"), "injection");
      if (sent.ok) await this.write("put", "injectionHigh", false);
    }
  }
}

function authorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  if (!env.CONTROL_KEY || !header.startsWith("Basic ")) return false;
  try {
    const decoded = atob(header.slice(6));
    return decoded.slice(decoded.indexOf(":") + 1) === env.CONTROL_KEY;
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const file = appFile(path);
    if (file) return file;
    // The service worker holds nothing secret, so it needs no login
    if (path === "/sw.js") {
      return new Response(serviceWorker, { headers: { "Content-Type": "text/javascript" } });
    }
    if (!authorized(request, env)) {
      return new Response("Login required", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="captar-alarm"' },
      });
    }

    const stub = env.P1_POLLER.get(env.P1_POLLER.idFromName("p1"), { locationHint: "weur" });

    if (path === "/test") {
      const result = await readP1(env, 30000);
      log(result);
      return Response.json(result);
    }
    if (path === "/start") return Response.json(await stub.start());
    if (path === "/stop") return Response.json(await stub.stop());
    if (path === "/push-test") return Response.json(await stub.test());
    if (path === "/settings" && request.method === "POST") {
      if (!request.headers.get("Content-Type")?.startsWith("application/json")) return new Response("Bad request", { status: 400 });
      return Response.json(await stub.saveSettings(await request.json()));
    }
    if (path === "/register" && request.method === "POST") {
      if (!request.headers.get("Content-Type")?.startsWith("application/json")) return new Response("Bad request", { status: 400 });
      const { fid } = await request.json();
      if (typeof fid !== "string" || !fid) return Response.json({ ok: false }, { status: 400 });
      return Response.json(await stub.registerPhone(fid));
    }
    if (path === "/") return new Response(page({ ...env, HOST: new URL(request.url).host }), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (path === "/status") return Response.json(await stub.status());
    return new Response("Not found", { status: 404 });
  },
};
