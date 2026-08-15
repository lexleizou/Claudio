import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  detectNcmPlaylistIntent,
  handleNcmPlaylistIntent,
} from "../services/ncm-playlist-intent.js";

const DispatchSchema = z.object({
  message: z.string().min(1).max(500),
});

interface DispatchCommand {
  type: "command";
  action: string;
  message?: string;
}

const COMMAND_PATTERNS: Array<{ pattern: RegExp; action: string; reply: string }> = [
  { pattern: /下一首|切歌|next/i, action: "next", reply: "好的，切下一首~" },
  { pattern: /上一首|previous/i, action: "prev", reply: "回到上一首~" },
  { pattern: /暂停|pause/i, action: "pause", reply: "已暂停" },
  { pattern: /^播放$|^play$/i, action: "play", reply: "继续播放~" },
  { pattern: /随机(播放)?|shuffle/i, action: "shuffle", reply: "随机播放模式已开启" },
  { pattern: /循环|单曲循环|repeat/i, action: "repeat", reply: "循环播放模式已开启" },
];

function detectCommand(text: string): DispatchCommand | null {
  const trimmed = text.trim();
  for (const { pattern, action, reply } of COMMAND_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { type: "command", action, message: reply };
    }
  }
  return null;
}

function detectSearch(text: string): string | null {
  // "推荐" messages should go to AI chat, not search
  if (/推荐/.test(text)) return null;
  const match = text.match(/^(?:搜索|播放|找|来一首?|听)\s*(.+)/);
  if (match?.[1]) {
    return match[1].trim();
  }
  const match2 = text.match(/^(.+?)(?:的歌|的音乐)$/);
  if (match2?.[1]) {
    return match2[1].trim();
  }
  return null;
}

function userFacingAiError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (/models cache|supports_reasoning_summaries/i.test(detail)) {
    return "Codex CLI 版本过旧，请升级后重试";
  }
  if (/not logged in|oauth|authentication/i.test(detail)) {
    return "Codex 尚未登录，请前往设置完成 ChatGPT OAuth";
  }
  if (/model.*(?:not found|unsupported)|unknown model/i.test(detail)) {
    return "当前 Codex 模型不可用，请在设置中更换模型";
  }
  return "AI 调用失败，请检查设置页的 Provider 状态后重试";
}

export async function dispatchRoutes(app: FastifyInstance) {
  // GET /api/song/cover?id=xxx — fetch cover URL by NCM song ID
  app.get<{ Querystring: { id: string } }>("/api/song/cover", async (request, reply) => {
    const { id } = request.query;
    if (!id) return reply.code(400).send({ error: "missing id" });
    try {
      const { ncm } = app.services;
      const detail = await ncm.getSongDetail(id);
      if (detail?.coverUrl) {
        return reply.redirect(detail.coverUrl);
      }
      return reply.code(404).send({ error: "not found" });
    } catch {
      return reply.code(500).send({ error: "search failed" });
    }
  });

  app.post<{ Body: { message: string } }>("/api/dispatch", async (request, reply) => {
    const { message } = DispatchSchema.parse(request.body);
    const trimmed = message.trim();

    // 1. Logged-in NetEase playlist fast-path. This must run before ordinary
    // search so phrases such as "查找我的歌单" never get delegated to the LLM.
    const playlistIntent = detectNcmPlaylistIntent(trimmed);
    if (playlistIntent) {
      const { ncm, playlist } = app.services;
      const result = await handleNcmPlaylistIntent(playlistIntent, ncm, playlist);
      return reply.send(result);
    }

    // 2. Command fast-path
    const cmd = detectCommand(trimmed);
    if (cmd) {
      const { action } = cmd;
      try {
        if (action === "next") {
          await fetch(`http://localhost:${process.env.PORT ?? 8080}/api/player/next`, { method: "POST" });
        } else if (action === "prev") {
          await fetch(`http://localhost:${process.env.PORT ?? 8080}/api/player/previous`, { method: "POST" });
        } else if (action === "pause") {
          await fetch(`http://localhost:${process.env.PORT ?? 8080}/api/player/pause`, { method: "POST" });
        } else if (action === "play") {
          await fetch(`http://localhost:${process.env.PORT ?? 8080}/api/player/play`, { method: "POST" });
        }
      } catch (err) {
        console.error("[dispatch] player command failed:", err);
      }
      return reply.send({ type: "command", action: cmd.action, message: cmd.message });
    }

    // 3. Search fast-path
    const searchQuery = detectSearch(trimmed);
    if (searchQuery) {
      const { ncm } = app.services;
      const results = await ncm.search(searchQuery, 5);
      return reply.send({ type: "search", query: searchQuery, results });
    }

    // 4. Natural language -> LLM structured reply (SSE stream)
    const { llm, context, ncm } = app.services;

    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    const sendEvent = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const contextStr = await context.buildContext(trimmed);
      sendEvent("status", { phase: "thinking" });

      const chatReply = await llm.generateChatReplyStream(
        trimmed,
        contextStr,
        (chunk: string) => {
          sendEvent("chunk", { text: chunk });
        }
      );

      // Enrich play songs with NCM search results (get audio URLs)
      if (chatReply.play && chatReply.play.length > 0) {
        for (const song of chatReply.play) {
          try {
            // Try artist + name first
            let results = await ncm.search(`${song.artist} ${song.name}`, 1);
            // Fallback: name only
            if (results.length === 0) {
              results = await ncm.search(song.name, 1);
            }
            if (results.length > 0) {
              song.id = results[0].id;
              song.cover = results[0].coverUrl;
            }
          } catch {
            // Keep original id if search fails
          }
        }
      }

      // Send structured reply as final event
      sendEvent("reply", chatReply);
      sendEvent("done", { totalItems: chatReply.play?.length ?? 0 });

      // Record songs to user profile (fire-and-forget)
      const { profile } = app.services;
      if (profile && chatReply.play && chatReply.play.length > 0) {
        for (const song of chatReply.play) {
          profile.recordListen(song.id, song.name, song.artist, "played").catch(() => {});
        }
        // Mark daily recommendation if not yet today
        profile.hasRecommendedToday().then((has) => {
          if (!has) {
            profile.markRecommendedToday(chatReply.play!.map((s) => s.id)).catch(() => {});
          }
        }).catch(() => {});
      }
    } catch (err) {
      console.error("[dispatch] Error:", err);
      sendEvent("error", { message: userFacingAiError(err) });
    } finally {
      reply.raw.end();
    }
  });
}
