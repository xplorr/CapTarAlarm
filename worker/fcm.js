// Sends FCM HTTP v1 messages using a Google service account (secret FCM_SERVICE_ACCOUNT)
let cached = { token: null, expires: 0 };

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encode = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

async function accessToken(account, fetcher) {
  if (cached.token && Date.now() < cached.expires) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  });
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));

  const response = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(signature)}`,
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`OAuth ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const data = await response.json();
  cached = { token: data.access_token, expires: Date.now() + (data.expires_in - 120) * 1000 };
  return cached.token;
}

export async function sendPush(env, fid, data, fetcher = fetch) {
  try {
    const account = JSON.parse(env.FCM_SERVICE_ACCOUNT);
    const response = await fetcher(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${await accessToken(account, fetcher)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          fid,
          data,
          webpush: { headers: { Urgency: "high", TTL: "300" } }, // drop alarms older than 5 minutes
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (response.ok) return { ok: true };
    return { ok: false, status: response.status, body: (await response.text()).slice(0, 300) };
  } catch (error) {
    return { ok: false, error: `${error.name}: ${error.message}` };
  }
}
