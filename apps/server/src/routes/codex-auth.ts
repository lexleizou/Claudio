import type { FastifyInstance } from "fastify";
import { loadConfig } from "../config.js";
import { CodexCliClient } from "../services/codex-cli-client.js";
import { isLocalAppRequest } from "./local-only.js";

export async function codexAuthRoutes(app: FastifyInstance) {
    const command = loadConfig().llm.codexCliPath;

    app.get("/api/codex/oauth/status", async () => {
        return CodexCliClient.checkOAuth(command);
    });

    app.post("/api/codex/oauth/login", async (request, reply) => {
        if (!isLocalAppRequest(request)) {
            return reply.code(403).send({
                ok: false,
                message: "Codex OAuth 登录只能从本机 Claudio 页面启动。",
            });
        }

        const status = await CodexCliClient.checkOAuth(command);
        if (!status.available) {
            return reply.code(503).send({
                ok: false,
                message: "未检测到 Codex CLI。请先安装 @openai/codex，或设置 CODEX_CLI_PATH。",
            });
        }

        try {
            const pid = await CodexCliClient.startOAuthLogin(command);
            return reply.code(202).send({
                ok: true,
                status: "pending",
                pid,
                message: "已启动 Codex ChatGPT OAuth，请在打开的浏览器中完成登录。",
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            app.log.error({ err: error }, "Failed to start Codex OAuth login");
            return reply.code(500).send({
                ok: false,
                message: `无法启动 Codex OAuth：${message}`,
            });
        }
    });
}
