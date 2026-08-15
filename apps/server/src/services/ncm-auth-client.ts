const NCM_INTERFACE = "https://interface.music.163.com";
const NCM_USER_AGENT = "NeteaseMusic/9.0.90 (iPhone; iOS 16.2; zh_CN)";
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

function getSetCookies(headers: Headers): string[] {
  const enhanced = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof enhanced.getSetCookie === "function") return enhanced.getSetCookie();
  const combined = headers.get("set-cookie");
  return combined ? combined.split(/,\s*(?=[^;,]+=)/) : [];
}

export function sanitizeAuthenticationCookies(headers: Headers): string {
  const approved = new Map<string, string>();
  for (const setCookie of getSetCookies(headers)) {
    const pair = setCookie.split(";", 1)[0]?.trim();
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (AUTH_COOKIE_NAMES.has(name) && value) approved.set(name, value);
  }
  return Array.from(approved, ([name, value]) => `${name}=${value}`).join("; ");
}

export class NcmQrAuthClient {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  private async post(path: string, body: URLSearchParams): Promise<Response> {
    const response = await this.fetchImpl(`${NCM_INTERFACE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": NCM_USER_AGENT,
        Cookie: "os=iPhone%20OS; appver=9.0.90; channel=distribution",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`NetEase QR API returned HTTP ${response.status}`);
    }
    return response;
  }

  async createQrSession(): Promise<{ key: string; qrUrl: string }> {
    const response = await this.post("/api/login/qrcode/unikey", new URLSearchParams({ type: "3" }));
    const data = await response.json() as { code?: number; unikey?: string; message?: string };
    if (data.code !== 200 || !data.unikey) {
      throw new Error(data.message || "NetEase did not return a QR login key");
    }
    return {
      key: data.unikey,
      qrUrl: `https://music.163.com/login?codekey=${encodeURIComponent(data.unikey)}`,
    };
  }

  async checkQrSession(key: string): Promise<NcmQrCheckResult> {
    const response = await this.post(
      "/api/login/qrcode/client/login",
      new URLSearchParams({ key, type: "3" }),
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
    if (state !== "authenticated") return { ...publicStatus, publicStatus };

    const cookie = sanitizeAuthenticationCookies(response.headers);
    if (!/(?:^|;\s*)MUSIC_U=/.test(cookie)) {
      throw new Error("NetEase reported login success without a MUSIC_U cookie");
    }
    return { ...publicStatus, cookie, publicStatus };
  }
}
