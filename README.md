# CapTar Alarm

A serverless, app-less quarter-hour peak alarm for a HomeWizard P1 meter, using Cloudflare and Firebase free plans.

- [1. Purpose](#1-purpose)
- [2. Constraints and design choices](#2-constraints-and-design-choices)
- [3. Requirements](#3-requirements)
- [4. Prepare the P1 meter](#4-prepare-the-p1-meter)
- [5. Port forwarding on the modem](#5-port-forwarding-on-the-modem)
- [6. Cloudflare: domain, DNS and proxy](#6-cloudflare-domain-dns-and-proxy)
- [7. Firebase notifications](#7-firebase-notifications)
- [8. Deploy the Worker](#8-deploy-the-worker)
- [9. Set up your phone](#9-set-up-your-phone)
- [10. Using the interface](#10-using-the-interface)
- [11. How the alarms work](#11-how-the-alarms-work)
- [12. Free plan limits](#12-free-plan-limits)
- [13. Troubleshooting](#13-troubleshooting)
- [14. Security and removal](#14-security-and-removal)

## 1. Purpose

In Flanders (Belgium), the capacity tariff (capaciteitstarief) bills part of the grid cost on your monthly peak: the highest average power drawn during any quarter-hour. CapTar Alarm polls your P1 meter every few seconds, forecasts the average at the end of the current quarter, and warns your Android phone while you can still switch something off.

An optional **Injection Alarm** tells you when you inject a lot of power into the grid (solar panels), so you can start a boiler or washing machine.

### How it works

```mermaid
flowchart TD
  P1["P1 meter (HTTPS, self-signed)"]
  R["Router port forward 8443 to 443"]
  CF["Cloudflare proxy on your domain (WAF + header rules)"]
  W["Cloudflare Worker + Durable Object"]
  F["Firebase Cloud Messaging"]
  A["Android phone (Chrome web app)"]
  W -- polls --> CF --> R --> P1
  W -- alarm --> F --> A
```

## 2. Constraints and design choices

- **Serverless:** no server, Raspberry Pi, NAS or home automation system on your network.
- **App-less:** no native Android app and nothing permanently running on the phone. A web page is installed from Chrome; push messages wake it.
- **Free:** only the free plans of Cloudflare and Firebase. A domain may have its own cost, depending on where you get it.
- A PC is needed only to install or update. It plays no role while the service runs.
- Limitations: the meter must be reachable from the internet; web notifications cannot reliably override Do Not Disturb; Android may delay messages; this is a convenience tool, not a safety or billing system.
- The 12-month average relies on the monthly peak history in the Belgian (Fluvius) P1 telegram.

## 3. Requirements

- HomeWizard P1 meter with firmware that supports **API v2**, on a Belgian digital meter with the P1 port enabled.
- Internet modem or router that allows port forwarding, with a public IPv4 address (not CGNAT).
- A **domain name managed by Cloudflare** (its DNS zone is active in your Cloudflare account).
- A **Cloudflare account**. The tested setup uses two free accounts: **account A** holds the domain and proxy, **account B** runs the Worker. A single account may work, but has not been tested.
- A Google account for Firebase.
- A Windows PC with **Node.js** (tested with version 24) and npm. Other systems can run the same npx commands.
- An Android phone with Google Chrome.

### Repository contents

| File | Purpose |
| --- | --- |
| worker/index.js | Worker routes and the Durable Object (polling, alarms, settings) |
| worker/alarm.js | Forecast and 12-month average calculations |
| worker/fcm.js | Sends Firebase Cloud Messaging messages |
| worker/stats.js | Usage counters for the Status panel |
| worker/page.js | User interface and service worker |
| worker/app.js | Web app manifest and icons |
| worker/wrangler.jsonc | Configuration. **You must edit this file.** |
| scripts/ | get-p1-token.ps1, test-p1.ps1, deploy.bat, set-secrets.bat |
| tools/make-icons.py | Optional: use your own icon (needs Python and Pillow) |

Clone this repository, or use **Code → Download ZIP** and unzip it, into a folder such as C:\captar-alarm. In this manual, replace these examples with your own values:

| Example | Meaning |
| --- | --- |
| 192.168.1.50 | Local IP address of the P1 meter |
| p1.example.com | Proxied hostname on your domain |
| 203.0.113.10 | Your public IP address |
| YOUR_PROXY_SECRET | Long random string you generate |

## 4. Prepare the P1 meter

### Fixed local IP address

In your modem or router, reserve the current IP address of the P1 meter (DHCP reservation), so it never changes.

### Create the API v2 token

In PowerShell, on your home network:

```powershell
cd C:\captar-alarm\scripts
powershell -ExecutionPolicy Bypass -File get-p1-token.ps1 -Ip 192.168.1.50
```

Press the button on the meter once when asked. The script then prints a 32-character token. Keep it private: it gives access to your meter data. To check it:

```powershell
powershell -ExecutionPolicy Bypass -File test-p1.ps1 -Ip 192.168.1.50
```

You should see JSON with power_w. The script also shows how many extra header bytes the meter accepts.

## 5. Port forwarding on the modem

**Read first:** this exposes the meter to the internet. The Cloudflare rules protect only requests that arrive through your hostname. Someone connecting to your public IP on port 8443 bypasses them; the P1 token still protects your data. If your modem can limit the forward to Cloudflare's IP ranges (cloudflare.com/ips), do so. Keep the meter firmware up to date.

1. Log in to your modem, or your provider's customer portal if port forwarding is managed there.
2. Open **Port forwarding** (also called virtual server or NAT rules).
3. Add a rule: protocol **TCP**, external port **8443**, internal IP **192.168.1.50**, internal port **443**.
4. Save and apply. If you have a second router, check that the forward reaches the network the meter is on.
5. Check that the WAN IP shown by the modem equals your public IP (for example on whatismyip.com). If not, you are behind CGNAT or another router.
6. Test from outside: a TCP check of 203.0.113.10:8443 on check-host.net, or your phone on mobile data. Do not share the result page, it shows your IP.

## 6. Cloudflare: domain, DNS and proxy

All steps in this chapter are in **account A** (the domain). Menu names can differ slightly as the dashboard evolves.

### 6.1 DNS record

1. Open your domain, then **DNS → Records → Add record**.
2. Type **A**, name **p1**, IPv4 address **your public IP**, proxy status **Proxied** (orange cloud).
3. Make sure there is **no AAAA record** for this name.

If your public IP changes, update this record. Alternatively, if your router supports dynamic DNS, use a proxied CNAME to the router's dynamic hostname.

### 6.2 Accept the self-signed certificate

1. Open **Rules → Configuration Rules → Create rule**.
2. Expression: (http.host eq "p1.example.com")
3. Set **SSL** to **Full** (not Full (strict)) and deploy.

No Origin Rule is needed, because the Worker calls port 8443 directly and Cloudflare supports that HTTPS port.

### 6.3 Block everyone except your Worker

Generate a random secret and keep it for chapter 8:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

1. Open **Security → Security rules** (or WAF → Custom rules) and create a custom rule.
2. Choose **Edit expression** and paste the line below with your values.
3. Action: **Block**. Deploy.

```text
(http.host eq "p1.example.com" and not any(http.request.headers["x-p1-secret"][*] eq "YOUR_PROXY_SECRET"))
```

### 6.4 Reduce headers (required)

The meter accepts only small request headers and answers **431 Header fields are too long** otherwise.

1. Open **Rules → Transform Rules → Modify Request Header** and create a rule.
2. Expression: (http.host eq "p1.example.com")
3. Add a **Remove** action for each of: **x-p1-secret**, **cf-connecting-ip**, **user-agent**, **accept**.
4. Deploy. The secret is checked by the rule of 6.3 before it is removed here.
5. Under **Network**, switch **IP Geolocation** off. This applies to the whole domain.

### 6.5 Verify

Open https://p1.example.com:8443/api in a browser. You should see a Cloudflare **block** page. If you see a response from the meter, fix rule 6.3 before continuing. If your Worker later gets status 403 although the secret is right, switch off **Bot Fight Mode** under Security.

## 7. Firebase notifications

On console.firebase.google.com (free Spark plan):

1. **Create a project.** Google Analytics is not needed.
2. **Project settings → General → Your apps → Web (&lt;/>)**. Register an app and note apiKey, projectId, messagingSenderId and appId.
3. **Project settings → Cloud Messaging → Web Push certificates → Generate key pair.** Copy the public key.
4. **Project settings → Service accounts → Generate new private key.** Save the file as **worker\service-account.json**. It is a password: never share or publish it.

Make sure the Firebase Cloud Messaging API (V1) is shown as enabled on the Cloud Messaging tab.

## 8. Deploy the Worker

### 8.1 Configure

Open **worker\wrangler.jsonc** in a text editor. Set **P1_URL** to https://p1.example.com:8443/api/measurement, fill in the four Firebase values and **VAPID_PUBLIC_KEY**. Do not put secrets in this file.

### 8.2 Log in and deploy (account B)

```powershell
cd C:\captar-alarm\worker
npx wrangler@4 login
npx wrangler@4 whoami
npx wrangler@4 deploy
```

Check that whoami shows the account meant to run the Worker (otherwise: npx wrangler@4 logout, then log in again). Accept the installation of wrangler, and register a workers.dev subdomain if asked. The first deploy also creates the Durable Object; nothing needs to be created by hand in the dashboard. Note the URL, for example https://p1-poller.your-subdomain.workers.dev.

### 8.3 Store the secrets

Run scripts\set-secrets.bat, or these commands in the worker folder:

```powershell
npx wrangler@4 secret put P1_TOKEN
npx wrangler@4 secret put P1_PROXY_SECRET
npx wrangler@4 secret put CONTROL_KEY
type service-account.json | npx wrangler@4 secret put FCM_SERVICE_ACCOUNT
```

| Secret | Value |
| --- | --- |
| P1_TOKEN | Token from chapter 4 |
| P1_PROXY_SECRET | Same string as in the WAF rule |
| CONTROL_KEY | A new long password for the web page |
| FCM_SERVICE_ACCOUNT | Complete content of service-account.json |

Delete service-account.json afterwards. Secrets can also be managed under **Workers & Pages → your Worker → Settings → Variables and Secrets**.

### 8.4 Test

Open &lt;your Worker URL>/test. Log in with any user name and CONTROL_KEY as password. A working setup returns "ok": true with power_w. Live logs: npx wrangler@4 tail, or the Worker's **Observability** tab.

## 9. Set up your phone

1. Open the Worker URL in **Chrome** and log in.
2. Use the Chrome menu **⋮ → Add to Home screen → Install**.
3. Open CapTar Alarm from the home screen and tap **Register this phone**. Allow notifications.
4. Tap **Send test notification**.
5. In Android settings, allow notifications with sound for the app and Chrome, and set Chrome's battery use to **Unrestricted**.

One phone can be registered at a time; registering another replaces it. Android may add a margin around the home screen icon; a web app cannot control this.

## 10. Using the interface

<p align="center"><img src="docs/images/main.png" width="320" alt="Main screen"></p>

| Setting or button | Meaning (default) |
| --- | --- |
| Threshold | Monthly Peak (default) or 12-month Rolling Average |
| Minimum threshold (W) | Lower bound of the alarm threshold (2500) |
| Allow multiple alarms per quarter | Alarm again when the forecast drops below the threshold and reaches it again (on) |
| Polling interval (s) | 2 to 60 seconds (5) |
| Injection alarm | Enables the solar surplus alarm (off) |
| Upper / Lower threshold (W) | Injection levels (1500 / 0). Positive is export, negative is import. Lower may be empty |
| Save settings | Applies the settings, also while running |
| Start service / Stop service | Starts or stops polling. Start also saves the settings |
| Status | Refreshes the status panels, which also load when the page opens |
| Register this phone | Links this phone to the service |
| Send test notification | Checks the notification path |

Numbers use Belgian notation (3.512,5). The forecast turns red when it reaches the threshold. The Status panel (sample data below) shows today's figures (UTC day) and figures since the last start. Quota values are estimates made by the service; byte counts exclude TLS overhead and headers added by Cloudflare.

<p align="center"><img src="docs/images/status.png" width="320" alt="Status panel"></p>

## 11. How the alarms work

### CapTar Alarm

```text
forecast (W) = (energy used this quarter in Wh
               + current import power (W) x seconds left / 3600) x 4

threshold    = highest of: minimum threshold, and
               monthly peak OR 12-month average
```

- The alarm triggers when the **forecast** reaches the threshold. While it stays there, no new alarm is sent.
- With **Allow multiple alarms per quarter**, it re-arms when the forecast drops below the threshold. Otherwise there is at most one alarm per quarter. Every new quarter resets it.
- Title example: Captar Alarm: 3.512 W · Threshold 3.012 W.
- The first forecast appears from the next quarter-hour after starting, because the energy counter at the start of the quarter is needed.
- A short, heavy load early in a quarter is projected over the remaining time and can cause a false alarm.

### 12-month rolling average

It is the average of the previous 11 monthly peaks and the current month's peak, each counted as at least 2500 W. With less history, only the available months are averaged. The history is fetched at service start and at each new month. In this mode, the notification also shows the forecast average, using the forecast quarter if it exceeds this month's peak. A quarter above the average but below this month's peak triggers an alarm although it does not raise the average.

### Injection Alarm

The injection value is **positive when exporting and negative when importing**. An alarm is sent once when the value rises above the upper threshold.

- With a lower threshold filled in, a second notification is sent when the value drops below it, and the upper alarm re-arms. The lower value must be below the upper one.
- With an empty lower threshold there is no second notification. The alarm re-arms when the value drops below 0, or below the upper threshold if that is negative.
- Title example: Injection Alarm: Export 240 W · Threshold 100 W.

### Notification content

Alarm type, current power, quarter average, quarter forecast, monthly peak and 12-month average. If the meter cannot be read for about a minute, one "P1 unreachable" warning is sent.

### Open a companion app from a notification (optional)

Tapping a notification opens CapTar Alarm. It can also open your own Android app: set **ANDROID_APP_PACKAGE** and **ANDROID_APP_SCHEME** in wrangler.jsonc and deploy. Chrome may require a tap on the **Open meter app** button. The app must accept the link with an extra intent filter on an exported activity:

```text
<intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="mymeter" android:host="open" />
</intent-filter>
```

This feature has not been verified with a companion app in this generic form.

## 12. Free plan limits

Limits at the time of writing; check Cloudflare's documentation for current values. Daily limits reset at 00:00 UTC. When one is exceeded, operations fail until the reset, so alarms stop.

| Resource per day | Free limit | Use at 5 s, 24 hours |
| --- | --- | --- |
| Durable Object requests | 100,000 | about 17,300 |
| Rows written | 100,000 | about 19,000 |
| Duration | 13,000 GB-s | about 11,000 GB-s |
| Worker requests | 100,000 | only page use |
| Log events (kept 3 days) | 200,000 | about 35,000 |

**Duration is the tightest limit (about 85%).** Do not run a second always-on Durable Object in account B. See usage under **Durable Objects** and under **Workers & Pages → Metrics**.

## 13. Troubleshooting

| Symptom | Check |
| --- | --- |
| Timeout | Use /test, which waits 30 s and shows the real status |
| 521, 522, 523 | Port forward, public IP, A record, no AAAA record, CGNAT |
| 525, 526 | SSL mode Full for the hostname (6.2) |
| 403 | Secret in rule and Worker equal; Bot Fight Mode |
| 401 in the JSON | P1_TOKEN |
| 431 | Header rule (6.4) and IP Geolocation off |
| Browser keeps asking to log in | CONTROL_KEY |
| Test notification fails | Register again; check Firebase values and FCM_SERVICE_ACCOUNT |
| History unavailable | The meter telegram holds no monthly history yet |
| Page looks old | Close and reopen; reinstall the app for icon changes |

## 14. Security and removal

- Never publish your wrangler.jsonc, secrets, service account file, public IP or logs without removing personal data.
- Use a long, unique CONTROL_KEY. To change a secret, run secret put again; for the proxy secret also update the WAF rule.
- Update code with npx wrangler@4 deploy; secrets and settings are kept.
- To remove everything: stop the service, delete the Worker, delete the DNS record and rules, remove the port forward, revoke the P1 user (DELETE /api/user) and delete the Firebase project.

This project is provided as is, without warranty, and is not affiliated with HomeWizard, Cloudflare, Google or Fluvius. Check the HomeWizard API licence terms before use.
