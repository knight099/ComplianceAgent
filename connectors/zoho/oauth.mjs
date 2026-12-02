// Zoho OAuth for Zoho People and ManageEngine Endpoint Central Cloud. Either a short-lived access
// token, or a refresh token with its client (recommended: it never expires and is exchanged on
// the relay). All values may be secret references, resolved on the relay (lib/secrets.mjs).
// accounts: the customer's Zoho data centre, for example https://accounts.zoho.in for India.
export async function zohoAccessToken({ accessToken, refreshToken, clientId, clientSecret, accounts = "https://accounts.zoho.com" }, send = fetch) {
  if (accessToken) return accessToken;
  if (!refreshToken || !clientId || !clientSecret) throw Error("Configure a Zoho access token, or a refresh token with its client ID and secret");
  const url = new URL(accounts.replace(/\/$/, "") + "/oauth/v2/token");
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) throw Error("The Zoho accounts address must use https");
  const res = await send(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" }).toString(),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw Error("Zoho refused the refresh token" + (body.error ? " (" + body.error + ")" : "") + ": HTTP " + res.status);
  return body.access_token;
}

export function zohoSettings(env = process.env, prefix = "ZOHO") {
  return {
    accessToken: env[prefix + "_ACCESS_TOKEN"], refreshToken: env[prefix + "_REFRESH_TOKEN"],
    clientId: env[prefix + "_CLIENT_ID"], clientSecret: env[prefix + "_CLIENT_SECRET"],
    accounts: env[prefix + "_ACCOUNTS_URL"] || "https://accounts.zoho.com",
  };
}
