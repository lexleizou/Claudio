import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { getSetting, setSetting } from "../db/settings.repo.js";
import { NcmQrAuthClient } from "../services/ncm-auth-client.js";
import { isLocalAppRequest } from "./local-only.js";

const QrCheckSchema = z.object({
  key: z.string().uuid(),
});

function requireLocalRequest(request: FastifyRequest, reply: FastifyReply): boolean {
  if (isLocalAppRequest(request)) return true;
  reply.code(403).send({
    ok: false,
    message: "网易云登录只能从本机 Claudio 页面操作。",
  });
  return false;
}

export async function ncmAuthRoutes(app: FastifyInstance) {
  const qrClient = new NcmQrAuthClient();

  app.get("/api/ncm/auth/status", async (request, reply) => {
    if (!requireLocalRequest(request, reply)) return;
    const status = await app.services.ncm.getAuthStatus();
    return {
      ...status,
      configured: Boolean(getSetting("ncm_cookie")),
    };
  });

  app.post("/api/ncm/auth/qr", async (request, reply) => {
    if (!requireLocalRequest(request, reply)) return;
    try {
      const session = await qrClient.createQrSession();
      const qrImage = await QRCode.toDataURL(session.qrUrl, {
        width: 240,
        margin: 2,
        errorCorrectionLevel: "M",
      });
      return {
        key: session.key,
        qrImage,
        expiresAt: Date.now() + 120_000,
      };
    } catch (error) {
      app.log.error({ err: error }, "Failed to create NetEase QR login session");
      return reply.code(502).send({
        ok: false,
        message: "暂时无法创建网易云登录二维码，请稍后重试。",
      });
    }
  });

  app.post("/api/ncm/auth/qr/check", async (request, reply) => {
    if (!requireLocalRequest(request, reply)) return;
    const parsed = QrCheckSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, message: "无效的二维码登录会话。" });
    }

    try {
      const result = await qrClient.checkQrSession(parsed.data.key);
      if (result.state !== "authenticated" || !result.cookie) {
        return result.publicStatus;
      }

      setSetting("ncm_cookie", result.cookie);
      app.services.ncm.setCredentials(result.cookie, getSetting("ncm_uid"));

      const account = await app.services.ncm.getAuthStatus();
      if (account.userId) {
        setSetting("ncm_uid", account.userId);
        app.services.ncm.setCredentials(result.cookie, account.userId);
      }

      return {
        ...result.publicStatus,
        account,
      };
    } catch (error) {
      app.log.error({ err: error }, "Failed to check NetEase QR login session");
      return reply.code(502).send({
        ok: false,
        message: "网易云登录状态检查失败，请刷新二维码后重试。",
      });
    }
  });

  app.post("/api/ncm/auth/logout", async (request, reply) => {
    if (!requireLocalRequest(request, reply)) return;
    setSetting("ncm_cookie", "");
    setSetting("ncm_uid", "");
    app.services.ncm.setCredentials();
    return {
      ok: true,
      message: "已清除 Claudio 本机的网易云登录，不影响其他设备。",
    };
  });
}
