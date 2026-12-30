// Service worker: one notification per alarm type
export const serviceWorker = `
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const [open] = await clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!open) return clients.openWindow("/?alarm=1");
    open.postMessage("alarm");
    return open.focus();
  })());
});
self.addEventListener("push", (event) => {
  const data = event.data?.json()?.data ?? {};
  event.waitUntil(self.registration.showNotification(data.title ?? "CapTar Alarm", {
    body: data.body ?? "", tag: data.tag ?? "p1", renotify: true, icon: "/icon-192-v2.png",
  }));
});
`;

export function page(env) {
  // Optional companion app, opened from a notification (see README). Empty = no button
  const { ANDROID_APP_PACKAGE: app, ANDROID_APP_SCHEME: scheme } = env;
  const appLink = app && scheme ? "intent://open#Intent;scheme=" + scheme + ";package=" + app +
    ";S.browser_fallback_url=" + encodeURIComponent("https://" + env.HOST + "/") + ";end" : "";
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0f1420">
<title>CapTar Alarm</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" type="image/png" href="/icon-192-v2.png">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, sans-serif; background: #0f1420; color: #e6e9f0; max-width: 28rem; margin: auto; padding: 0 .5rem 1rem; }
  h1 { text-align: center; font-size: 1.4rem; margin: 1rem 0 .8rem; }
  h2 { font-size: .85rem; color: #8b95a9; text-transform: uppercase; margin: 0 0 .5rem; }
  section { background: #1a2132; border-radius: 1rem; padding: .8rem; margin-bottom: .7rem; }
  .row { display: flex; justify-content: space-between; align-items: center; gap: .75rem; padding: .4rem; border-bottom: 1px solid #2a3346; }
  .row > :last-child { text-align: right; }
  .cols > span:first-child { flex: 1; }
  .cols > span:not(:first-child) { width: 6.5rem; text-align: right; }
  input, select { background: #0f1420; color: inherit; border: 1px solid #34405a; border-radius: .5rem; padding: .4rem .5rem; font-size: 1rem; text-align: right; }
  input[type=number] { width: 6.3rem; }
  input[type=checkbox] { width: 1.3rem; height: 1.3rem; }
  input, button { accent-color: #3b82f6; }
  input:focus, button.pick:focus { outline: none; border: 1px solid #46608f; }
  button.pick { white-space: nowrap; width: auto; margin: 0; padding: .4rem .6rem; background: #0f1420; border: 1px solid #34405a; border-radius: .5rem; }
  dialog { width: min(20rem, 90vw); padding: .9rem; border: 0; border-radius: 1rem; background: #2b2f36; color: #e6e9f0; font-size: 1rem; }
  dialog::backdrop { background: rgb(0 0 0 / .6); }
  dialog label { display: flex; align-items: center; gap: .75rem; padding: .8rem .25rem; }
  dialog input { width: 1.2rem; height: 1.2rem; margin: 0; accent-color: #3b82f6; }
  button { display: block; width: 100%; padding: .8rem; margin-top: .55rem; font-size: 1rem; border: 0; border-radius: .7rem; background: #2a3550; color: inherit; }
  .buttons button:first-child { margin-top: 0; }
  .open { display: block; text-align: center; padding: .8rem; margin-bottom: .7rem; border-radius: .7rem; background: #2563eb; color: #fff; text-decoration: none; }
  .open[hidden] { display: none; }
  .go { background: #1f8a5b; } .stop { background: #a33c46; }
  #message { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); width: max-content; max-width: 70vw; box-shadow: 0 .5rem 2rem rgb(0 0 0 / .6); margin: 0; padding: .7rem; border-radius: .7rem; background: #34405a; color: #e6e9f0; text-align: center; }
  #message:empty { display: none; }
</style>
<h1>⚡ CapTar Alarm</h1>
${appLink ? `<a id="openApp" class="open" href="${appLink}" hidden>Open meter app</a>` : ""}
<section>
  <h2>Settings</h2>
  <div class="row">Threshold <button type="button" id="pick" class="pick"></button><input id="mode" type="hidden" value="month"></div>
  <label class="row">Minimum threshold (W) <input id="min" type="number"></label>
  <label class="row">Allow multiple alarms per quarter <input id="multiple" type="checkbox" checked></label>
  <label class="row">Polling interval (s) <input id="interval" type="number" min="2" max="60"></label>
  <label class="row">Injection alarm <input id="injection" type="checkbox"></label>
  <label class="row">Upper threshold (W) <input id="upper" type="number"></label>
  <label class="row">Lower threshold (W) <input id="lower" type="number" placeholder="none"></label>
  <button id="save">Save settings</button>
</section>
<section class="buttons">
  <button id="start" class="go">Start service</button>
  <button id="stop" class="stop">Stop service</button>
  <button id="status">Status</button>
  <button id="register">Register this phone</button>
  <button id="test">Send test notification</button>
</section>
<p id="message"></p>
<dialog id="picker">
  <label><input type="radio" name="mode" value="month"> Monthly Peak</label>
  <label><input type="radio" name="mode" value="rolling"> 12-month Rolling Average</label>
</dialog>
<div id="report"></div>
<script type="module">
  const $ = (id) => document.getElementById(id);
  let timer;
  const say = (text) => {
    $("message").textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => { $("message").textContent = ""; }, 5000);
  };
  const api = async (path, body) => (await fetch(path, body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const on = (id, action) => { $(id).onclick = () => action().catch((e) => say(e.message)); };

  const number = (n) => Math.round(n).toLocaleString("nl-BE");
  const decimals = (n, d) => n.toLocaleString("nl-BE", { minimumFractionDigits: d, maximumFractionDigits: d });
  const bytes = (n) => n < 1048576 ? decimals(n / 1024, 1) + " KB" : decimals(n / 1048576, 2) + " MB";
  const card = (title, rows, red) => {
    const section = document.createElement("section");
    section.append(Object.assign(document.createElement("h2"), { textContent: title }));
    for (const cells of rows) {
      const row = Object.assign(document.createElement("div"), { className: cells.length > 2 ? "row cols" : "row" });
      for (const text of cells) row.append(Object.assign(document.createElement("span"), { textContent: text }));
      if (cells[0] === red) row.lastChild.style.color = "#ff6b6b";
      section.append(row);
    }
    $("report").append(section);
  };

  const showStatus = async () => {
    const s = await api("/status");
    const { today, total, startedAt, stoppedAt } = s.stats;
    const minutes = startedAt ? Math.floor(((stoppedAt ?? Date.now()) - startedAt) / 60000) : 0;
    $("report").replaceChildren();
    card("Service", [
      ["State", s.running ? "Running" : "Stopped"],
      ["Phone registered", s.phoneRegistered ? "Yes" : "No"],
      [s.running ? "Running for" : "Last run lasted", Math.floor(minutes / 1440) + " d " + Math.floor(minutes / 60) % 24 + " h " + minutes % 60 + " min"],
    ]);
    if (s.last) card("Last reading " + s.last.time.slice(11), [
      ["Threshold", number(s.last.threshold) + " W"],
      ...s.last.info.map((line) => line.split(": ")),
    ], s.last.forecast >= s.last.threshold ? "Quarter forecast" : null);
    const quota = (label, key, limit) => [label + " (max " + number(limit) + ")",
      number(today[key]) + " (" + decimals(100 * today[key] / limit, 1) + "%)", number(total[key])];
    const traffic = (label, key, format = number) => [label, format(today[key]), format(total[key])];
    const header = ["", "Today", "Since start"];
    card("Free plan (estimate)", [
      header,
      quota("DO requests", "doRequests", 100000),
      quota("Rows written", "writes", 100000),
      quota("Duration GB-s", "gbs", 13000),
      quota("Log events", "logs", 200000),
    ]);
    card("Traffic", [
      header,
      ["All requests", number(today.p1 + today.push), number(total.p1 + total.push)],
      ["All failed", number(today.p1Failed + today.pushFailed), number(total.p1Failed + total.pushFailed)],
      traffic("P1 readings", "p1"), traffic("P1 failed", "p1Failed"),
      traffic("Notifications", "push"), traffic("Notifications failed", "pushFailed"),
      traffic("Sent", "sent", bytes), traffic("Received", "received", bytes),
    ]);
  };

  // Own threshold picker: Android's native popup cannot be styled
  const radios = [...document.querySelectorAll("#picker input")];
  const showMode = () => {
    const chosen = radios.find((radio) => radio.value === $("mode").value);
    chosen.checked = true;
    $("pick").textContent = chosen.parentElement.textContent.trim() + " ▾";
  };
  for (const radio of radios) {
    radio.onclick = () => { $("mode").value = radio.value; showMode(); $("picker").close(); };
  }
  $("pick").onclick = () => $("picker").showModal();
  $("picker").onclick = (e) => { if (e.target === $("picker")) $("picker").close(); };
  showMode();

  const save = async () => {
    const result = await api("/settings", {
      mode: $("mode").value, injection: $("injection").checked, multiple: $("multiple").checked,
      min: $("min").value, interval: $("interval").value, upper: $("upper").value, lower: $("lower").value,
    });
    say(result.ok ? "Settings saved" : result.error);
    return result.ok;
  };
  on("save", save);
  on("start", async () => { if (await save()) { await api("/start"); say("Service started"); await showStatus(); } });
  on("stop", async () => { await api("/stop"); say("Service stopped"); await showStatus(); });
  on("status", async () => { say(""); await showStatus(); });
  on("test", async () => { const r = await api("/push-test"); say(r.ok ? "Test sent" : r.error ?? r.body); });
  on("register", async () => {
    if (await Notification.requestPermission() !== "granted") return say("Notifications are not allowed");
    say("Registering...");
    const sdk = "https://www.gstatic.com/firebasejs/12.17.1/";
    const { initializeApp } = await import(sdk + "firebase-app.js");
    const { getMessaging, register, onRegistered } = await import(sdk + "firebase-messaging.js");
    await navigator.serviceWorker.register("/sw.js");
    const messaging = getMessaging(initializeApp(${JSON.stringify(env.FIREBASE_CONFIG)}));
    onRegistered(messaging, async (fid) => say((await api("/register", { fid })).message));
    await register(messaging, {
      vapidKey: ${JSON.stringify(env.VAPID_PUBLIC_KEY)},
      serviceWorkerRegistration: await navigator.serviceWorker.ready,
    });
  });

  navigator.serviceWorker.register("/sw.js");

  const { settings } = await api("/status");
  for (const id of ["mode", "min", "interval", "upper", "lower"]) $(id).value = settings[id];
  $("injection").checked = settings.injection;
  $("multiple").checked = settings.multiple;
  showMode();
  await showStatus();

  navigator.serviceWorker.onmessage = () => {
    if ($("openApp")) $("openApp").hidden = false;
    scrollTo(0, 0);
    showStatus();
  };
  if (new URLSearchParams(location.search).has("alarm")) {
    history.replaceState(null, "", "/");
    if ($("openApp")) {
      $("openApp").hidden = false;
      location.href = $("openApp").href; // Chrome may require a tap on the button instead
    }
  }
</script>`;
}
