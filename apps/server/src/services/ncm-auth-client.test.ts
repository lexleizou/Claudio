import assert from "node:assert/strict";
import test from "node:test";
import { NcmQrAuthClient } from "./ncm-auth-client.js";

function jsonResponse(body: unknown, cookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "application/json" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status: 200, headers });
}

function cookieValue(init: RequestInit | undefined, name: string): string | undefined {
  const headers = new Headers(init?.headers);
  const cookie = headers.get("cookie") ?? "";
  for (const pair of cookie.split(";")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const key = decodeURIComponent(pair.slice(0, separator).trim());
    if (key === name) return decodeURIComponent(pair.slice(separator + 1).trim());
  }
  return undefined;
}

async function createClientForStatus(
  status: { code: number; message: string },
  statusCookies: string[] = [],
): Promise<{ client: NcmQrAuthClient; key: string }> {
  const key = `key-${status.code}`;
  let call = 0;
  const client = new NcmQrAuthClient(async () => {
    call += 1;
    return call === 1
      ? jsonResponse({ code: 200, unikey: key })
      : jsonResponse(status, statusCookies);
  });
  await client.createQrSession();
  return { client, key };
}

test("creates an eapi type=3 QR session whose chainId matches its device", async () => {
  let request: { url: string; init?: RequestInit } | undefined;
  const client = new NcmQrAuthClient(async (url, init) => {
    request = { url: String(url), init };
    return jsonResponse({ code: 200, unikey: "123e4567-e89b-12d3-a456-426614174000" });
  });

  const session = await client.createQrSession();

  assert.equal(session.key, "123e4567-e89b-12d3-a456-426614174000");
  const qrUrl = new URL(session.qrUrl);
  assert.equal(qrUrl.origin, "https://music.163.com");
  assert.equal(qrUrl.pathname, "/login");
  assert.equal(qrUrl.searchParams.get("codekey"), session.key);
  const chainId = qrUrl.searchParams.get("chainId") ?? "";
  assert.match(chainId, /^v1_[0-9A-F]{52}_web_login_\d+$/);

  assert.match(request?.url ?? "", /\/eapi\/login\/qrcode\/unikey$/);
  assert.match(String(request?.init?.body), /^params=[0-9A-F]+$/);
  const deviceId = cookieValue(request?.init, "deviceId");
  assert.match(deviceId ?? "", /^[0-9A-F]{52}$/);
  assert.equal(chainId.split("_")[1], deviceId);
});

test("reuses one device session and merges temporary cookies while polling", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  let call = 0;
  const client = new NcmQrAuthClient(async (url, init) => {
    requests.push({ url: String(url), init });
    call += 1;
    return call === 1
      ? jsonResponse(
          { code: 200, unikey: "stable-key" },
          ["MUSIC_A=anonymous-token; Path=/; HttpOnly"],
        )
      : jsonResponse({ code: 801, message: "等待扫码" });
  });

  const session = await client.createQrSession();
  await client.checkQrSession(session.key);

  assert.equal(cookieValue(requests[0]?.init, "deviceId"), cookieValue(requests[1]?.init, "deviceId"));
  assert.equal(cookieValue(requests[1]?.init, "MUSIC_A"), "anonymous-token");
  assert.match(requests[1]?.url ?? "", /\/eapi\/login\/qrcode\/client\/login$/);
});

test("maps waiting, scanned, and expired QR states", async () => {
  for (const expected of [
    { code: 801, state: "waiting", message: "等待扫码" },
    { code: 802, state: "scanned", message: "待确认" },
    { code: 800, state: "expired", message: "二维码已过期" },
  ] as const) {
    const { client, key } = await createClientForStatus(expected);
    assert.equal((await client.checkQrSession(key)).state, expected.state);
  }
});

test("keeps only approved authentication cookies on success", async () => {
  const { client, key } = await createClientForStatus(
    { code: 803, message: "授权登录成功" },
    [
      "MUSIC_U=secret-value; Max-Age=31536000; Path=/; HttpOnly",
      "__csrf=csrf-value; Path=/",
      "unrelated=must-not-be-saved; Path=/",
    ],
  );

  const result = await client.checkQrSession(key);

  assert.equal(result.state, "authenticated");
  assert.equal(result.cookie, "MUSIC_U=secret-value; __csrf=csrf-value");
  assert.equal(JSON.stringify(result.publicStatus), JSON.stringify({
    code: 803,
    state: "authenticated",
    message: "授权登录成功",
  }));
  assert.doesNotMatch(JSON.stringify(result.publicStatus), /secret-value|csrf-value/);
});

test("rejects a success response without MUSIC_U", async () => {
  const { client, key } = await createClientForStatus(
    { code: 803, message: "授权登录成功" },
    ["NMTID=anonymous-only; Path=/"],
  );

  await assert.rejects(() => client.checkQrSession(key), /MUSIC_U/);
});

test("rejects unknown QR keys instead of creating an unrelated device session", async () => {
  const client = new NcmQrAuthClient(async () => jsonResponse({ code: 801 }));
  await assert.rejects(() => client.checkQrSession("unknown"), /missing or expired/);
});
