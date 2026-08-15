import type { FastifyRequest } from "fastify";

export function isLocalAppRequest(request: FastifyRequest): boolean {
  const isLoopback = request.ip === "127.0.0.1"
    || request.ip === "::1"
    || request.ip === "::ffff:127.0.0.1";
  if (!isLoopback) return false;

  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:"
      && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
}
