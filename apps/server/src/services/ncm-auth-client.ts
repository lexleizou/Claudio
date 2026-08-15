import { createCipheriv, createHash, randomBytes } from "node:crypto";

const NCM_INTERFACE = "https://interface.music.163.com";
const NCM_USER_AGENT = "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)";
const EAPI_KEY = "e82ckenh8dichen8";
const QR_SESSION_TTL_MS = 3 * 60_000;
const AUTH_COOKIE_NAMES = new Set(["MUSIC_U", "__csrf", "MUSIC_A", "NMTID"]);

export type NcmQrState = "expired" | "waiting" | "scanned" | "authenticated";

export interface NcmQrPublicStatus {
  code: 800 | 801 | 802 | 803;
  state: NcmQrState;
  message: string;
}

export interface NcmQrCheckResult extends NcmQrPublicStatus {
  cookie?: string;
  publicStatus: NcmQrPublicStatus;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type NcmQrDeviceSession = {
  createdAt: number;
  deviceId: string;
  cookies: Map<string, string>;
};

function getSetCookies(headers: Headers): string[] {
  const enhanced = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof enhanced.getSetCookie === "function") return enhanced.getSetCookie();
  const combined = headers.get("set-cookie");
  return combined ? combined.split(/,\s*(?=[^;,]+=)/) : [];
}

function parseSetCookiePairs(headers: Headers): Map<string, string> {
  const parsed = new Map<string, string>();
  for (const setCookie of getSetCookies(headers)) {
    const pair = setCookie.split(";", 1)[0]?.trim();
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (name && value) parsed.set(name, value);
  }
  return parsed;
}

function serializeCookies(cookies: Map<string, string>): string {
  return Array.from(
    cookies,
    ([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
  ).join("; ");
}

function serializeApprovedCookies(cookies: Map<string, string>): string {
  return Array.from(cookies)
    .filter(([name, value]) => AUTH_COOKIE_NAMES.has(name) && value)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

export function sanitizeAuthenticationCookies(headers: Headers): string {
  return serializeApprovedCookies(parseSetCookiePairs(headers));
}

function createDeviceSession(): NcmQrDeviceSession {
  const deviceId = randomBytes(26).toString("hex").toUpperCase();
  const ntesNuid = randomBytes(16).toString("hex");
  const randomPrefix = randomBytes(3).toString("hex").slice(0, 6);
  const now = Date.now();
  return {
    createdAt: now,
    deviceId,
    cookies: new Map([
      ["__remember_me", "true"],
      ["ntes_kaola_ad", "1"],
      ["_ntes_nuid", ntesNuid],
      ["_ntes_nnid", `${ntesNuid},${now}`],
      ["WNMCID", `${randomPrefix}.${now}.01.0`],
      ["WEVNSM", "1.0.0"],
      ["osver", "Microsoft-Windows-10-Professional-build-19045-64bit"],
      ["deviceId", deviceId],
      ["sDeviceId", deviceId],
      ["os", "pc"],
      ["channel", "netease"],
      ["appver", "3.1.17.204416"],
    ]),
  };
}

function eapiEncrypt(path: string, data: Record<string, unknown>): string {
  const text = JSON.stringify(data);
  const digest = createHash("md5")
    .update(`nobody${path}use${text}md5forencrypt`)
    .digest("hex");
  const plaintext = `${path}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  const cipher = createCipheriv("aes-128-ecb", Buffer.from(EAPI_KEY, "utf8"), null);
  return Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
    .toString("hex")
    .toUpperCase();
}

function requestId(): string {
  return `${Date.now()}_${Math.floor(Math.random() * 1000).toString().padStart(4, "0")}`;
}

export class NcmQrAuthClient {
  private readonly sessions = new Map<string, NcmQrDeviceSession>();

  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private cleanupSessions(): void {
    const cutoff = Date.now() - QR_SESSION_TTL_MS;
    for (const [key, session] of this.sessions) {
      if (session.createdAt < cutoff) this.sessions.delete(key);
    }
  }

  private async post(
    path: string,
    data: Record<string, string>,
    session: NcmQrDeviceSession,
  ): Promise<Response> {
    const header: Record<string, string> = {
      osver: session.cookies.get("osver") ?? "",
      deviceId: session.deviceId,
      os: session.cookies.get("os") ?? "pc",
      appver: session.cookies.get("appver") ?? "3.1.17.204416",
      versioncode: "140",
      mobilename: "",
      buildver: Date.now().toString().slice(0, 10),
      resolution: "1920x1080",
      __csrf: session.cookies.get("__csrf") ?? "",
      channel: session.cookies.get("channel") ?? "netease",
      requestId: requestId(),
    };
    for (const name of ["MUSIC_U", "MUSIC_A"] as const) {
      const value = session.cookies.get(name);
      if (value) header[name] = value;
    }

    const params = eapiEncrypt(path, { ...data, e_r: false, header });
    const response = await this.fetchImpl(
      `${NCM_INTERFACE}/eapi/${path.slice("/api/".length)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": NCM_USER_AGENT,
          Cookie: serializeCookies(new Map(Object.entries(header))),
        },
        body: new URLSearchParams({ params }).toString(),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      throw new Error(`NetEase QR API returned HTTP ${response.status}`);
    }
    for (const [name, value] of parseSetCookiePairs(response.headers)) {
      session.cookies.set(name, value);
    }
    return response;
  }

  async createQrSession(): Promise<{ key: string; qrUrl: string }> {
    this.cleanupSessions();
    const deviceSession = createDeviceSession();
    const response = await this.post(
      "/api/login/qrcode/unikey",
      { type: "3" },
      deviceSession,
    );
    const data = await response.json() as { code?: number; unikey?: string; message?: string };
    if (data.code !== 200 || !data.unikey) {
      throw new Error(data.message || "NetEase did not return a QR login key");
    }

    this.sessions.set(data.unikey, deviceSession);
    const chainId = `v1_${deviceSession.deviceId}_web_login_${Date.now()}`;
    return {
      key: data.unikey,
      qrUrl: `https://music.163.com/login?codekey=${encodeURIComponent(data.unikey)}&chainId=${encodeURIComponent(chainId)}`,
    };
  }

  async checkQrSession(key: string): Promise<NcmQrCheckResult> {
    this.cleanupSessions();
    const deviceSession = this.sessions.get(key);
    if (!deviceSession) throw new Error("NetEase QR session is missing or expired");

    const response = await this.post(
      "/api/login/qrcode/client/login",
      { key, type: "3" },
      deviceSession,
    );
    const data = await response.json() as { code?: number; message?: string };
    const code = data.code;
    const stateByCode: Partial<Record<number, NcmQrState>> = {
      800: "expired",
      801: "waiting",
      802: "scanned",
      803: "authenticated",
    };
    const state = code === undefined ? undefined : stateByCode[code];
    if (!state || (code !== 800 && code !== 801 && code !== 802 && code !== 803)) {
      throw new Error(data.message || `Unexpected NetEase QR status: ${String(code)}`);
    }

    const publicStatus: NcmQrPublicStatus = {
      code,
      state,
      message: data.message || state,
    };
    if (state === "expired") this.sessions.delete(key);
    if (state !== "authenticated") return { ...publicStatus, publicStatus };

    const cookie = serializeApprovedCookies(deviceSession.cookies);
    this.sessions.delete(key);
    if (!/(?:^|;\s*)MUSIC_U=/.test(cookie)) {
      throw new Error("NetEase reported login success without a MUSIC_U cookie");
    }
    return { ...publicStatus, cookie, publicStatus };
  }
}
