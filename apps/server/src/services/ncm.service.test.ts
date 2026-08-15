import assert from "node:assert/strict";
import test from "node:test";
import { NeteaseNcmService } from "./ncm.service.js";

test("forwards credentials to a loopback proxy in a header, never in the URL", async () => {
  let seenUrl = "";
  let seenHeaders: HeadersInit | undefined;
  const service = new NeteaseNcmService(
    "http://127.0.0.1:13000",
    "MUSIC_U=first-secret",
    "42",
    async (input, init) => {
      seenUrl = String(input);
      seenHeaders = init?.headers;
      return new Response(JSON.stringify({ result: { songs: [] } }), { status: 200 });
    },
  );

  await service.search("test", 1);

  assert.doesNotMatch(seenUrl, /first-secret|cookie=/i);
  assert.equal(new Headers(seenHeaders).get("x-ncm-cookie"), "MUSIC_U=first-secret");
});

test("uses updated credentials without restarting", async () => {
  const seenCookies: Array<string | null> = [];
  const service = new NeteaseNcmService(
    "http://localhost:3000",
    "MUSIC_U=old",
    "42",
    async (_input, init) => {
      seenCookies.push(new Headers(init?.headers).get("x-ncm-cookie"));
      return new Response(JSON.stringify({ result: { songs: [] } }), { status: 200 });
    },
  );

  await service.search("one");
  service.setCredentials("MUSIC_U=new", "84");
  await service.search("two");

  assert.deepEqual(seenCookies, ["MUSIC_U=old", "MUSIC_U=new"]);
});

test("does not forward local credentials to a remote proxy", async () => {
  let seenHeaders: HeadersInit | undefined;
  const service = new NeteaseNcmService(
    "https://example.com/ncm/",
    "MUSIC_U=must-stay-local",
    "42",
    async (_input, init) => {
      seenHeaders = init?.headers;
      return new Response(JSON.stringify({ result: { songs: [] } }), { status: 200 });
    },
  );

  await service.search("test");

  assert.equal(new Headers(seenHeaders).get("x-ncm-cookie"), null);
});

test("returns a sanitized account status", async () => {
  const service = new NeteaseNcmService(
    "http://127.0.0.1:3000",
    "MUSIC_U=secret",
    undefined,
    async () => new Response(JSON.stringify({
      code: 200,
      account: { id: 123 },
      profile: { nickname: "Listener", avatarUrl: "https://img.example/avatar.jpg" },
    }), { status: 200 }),
  );

  const status = await service.getAuthStatus();

  assert.deepEqual(status, {
    authenticated: true,
    userId: "123",
    nickname: "Listener",
    avatarUrl: "https://img.example/avatar.jpg",
  });
  assert.doesNotMatch(JSON.stringify(status), /MUSIC_U|secret/);
});
