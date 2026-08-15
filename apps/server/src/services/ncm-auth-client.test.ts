import assert from "node:assert/strict";
import test from "node:test";
import { NcmQrAuthClient } from "./ncm-auth-client.js";

function jsonResponse(body: unknown, cookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "application/json" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status: 200, headers });
}

test("creates a type=3 QR session", async () => {
  let request: { url: string; init?: RequestInit } | undefined;
  const client = new NcmQrAuthClient(async (url, init) => {
    request = { url: String(url), init };
    return jsonResponse({ code: 200, unikey: "123e4567-e89b-12d3-a456-426614174000" });
  });

  const session = await client.createQrSession();

  assert.equal(session.key, "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(session.qrUrl, "https://music.163.com/login?codekey=123e4567-e89b-12d3-a456-426614174000");
  assert.match(request?.url ?? "", /\/api\/login\/qrcode\/unikey$/);
  assert.equal(String(request?.init?.body), "type=3");
});

test("maps waiting, scanned, and expired QR states", async () => {
  const responses = [
    { code: 801, message: "等待扫码" },
    { code: 802, message: "待确认" },
    { code: 800, message: "二维码已过期" },
  ];
  const client = new NcmQrAuthClient(async () => jsonResponse(responses.shift()));

  assert.equal((await client.checkQrSession("key-a")).state, "waiting");
  assert.equal((await client.checkQrSession("key-b")).state, "scanned");
  assert.equal((await client.checkQrSession("key-c")).state, "expired");
});

test("keeps only approved authentication cookies on success", async () => {
  const client = new NcmQrAuthClient(async () => jsonResponse(
    { code: 803, message: "授权登录成功" },
    [
      "MUSIC_U=secret-value; Max-Age=31536000; Path=/; HttpOnly",
      "__csrf=csrf-value; Path=/",
      "unrelated=must-not-be-saved; Path=/",
    ],
  ));

  const result = await client.checkQrSession("key");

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
  const client = new NcmQrAuthClient(async () => jsonResponse(
    { code: 803, message: "授权登录成功" },
    ["NMTID=anonymous-only; Path=/"],
  ));

  await assert.rejects(() => client.checkQrSession("key"), /MUSIC_U/);
});
