import type { FastifyInstance } from "fastify";
import { getAllSettings, setSetting } from "../db/settings.repo.js";
import { parseLlmProvider } from "../config.js";

const MASKED_VALUE = "***已配置***";
const SENSITIVE_KEYS = [
  "llm_api_key",
  "claude_api_key",
  "fish_audio_api_key",
  "openweather_api_key",
  "feishu_app_secret",
  "ncm_cookie",
];

const LEGACY_LLM_ALIASES: Array<[string, string]> = [
  ["llm_api_key", "claude_api_key"],
  ["llm_base_url", "claude_base_url"],
  ["llm_model", "claude_model"],
];

function withLegacyLlmAliases(settings: Record<string, string>): Record<string, string> {
  const normalized = { ...settings };
  for (const [currentKey, legacyKey] of LEGACY_LLM_ALIASES) {
    if (!normalized[currentKey] && normalized[legacyKey]) {
      normalized[currentKey] = normalized[legacyKey];
    }
  }
  return normalized;
}

function maskSensitive(settings: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (SENSITIVE_KEYS.includes(key) && value) {
      masked[key] = MASKED_VALUE;
    } else {
      masked[key] = value;
    }
  }
  return masked;
}

export async function settingsRoutes(app: FastifyInstance) {
  app.get("/api/settings", async () => {
    const settings = withLegacyLlmAliases(getAllSettings());
    return maskSensitive(settings);
  });

  app.put("/api/settings", async (request) => {
    const body = request.body as Record<string, string>;
    for (const [key, value] of Object.entries(body)) {
      if (typeof value !== "string" || value === MASKED_VALUE) continue;
      if (key === "llm_provider") {
        setSetting(key, parseLlmProvider(value));
      } else {
        setSetting(key, value);
      }
    }
    return { ok: true };
  });
}
