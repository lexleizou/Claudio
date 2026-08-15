import type { LlmProvider } from "./services/llm-client.js";

export interface AppConfig {
  port: number;
  databaseUrl: string;
  llm: {
    provider: LlmProvider;
    apiKey: string;
    baseUrl: string;
    model: string;
  };
  ncm: {
    apiBaseUrl: string;
    uid: string;
  };
  fishAudio: {
    apiKey: string;
    voiceId: string;
  };
  openWeather: {
    apiKey: string;
    city: string;
  };
  feishu: {
    appId: string;
    appSecret: string;
  };
}

function env(key: string, fallback = ""): string {
  return process.env[key] ?? fallback;
}

export function parseLlmProvider(value?: string): LlmProvider {
  const normalized = value?.trim().toLowerCase() || "anthropic";
  if (
    normalized === "anthropic" ||
    normalized === "openai" ||
    normalized === "openai-compatible"
  ) {
    return normalized;
  }
  throw new Error(
    `Unsupported LLM provider "${value}". Use anthropic, openai, or openai-compatible.`
  );
}

export function defaultLlmBaseUrl(provider: LlmProvider): string {
  switch (provider) {
    case "anthropic":
      return "https://api.anthropic.com";
    case "openai":
      return "https://api.openai.com";
    case "openai-compatible":
      return "https://api.openai.com";
  }
}

export function defaultLlmModel(provider: LlmProvider): string {
  switch (provider) {
    case "anthropic":
      return "claude-sonnet-4-20250514";
    case "openai":
      return "gpt-5.3-codex";
    case "openai-compatible":
      return "gpt-5.3-codex";
  }
}

export function loadConfig(): AppConfig {
  const provider = parseLlmProvider(env("LLM_PROVIDER", "anthropic"));

  return {
    port: Number(env("SERVER_PORT", "8080")),
    databaseUrl: env("DATABASE_URL", "file:./data/ai-radio.sqlite"),
    llm: {
      provider,
      apiKey: env("LLM_API_KEY", env("CLAUDE_API_KEY")),
      baseUrl: env(
        "LLM_BASE_URL",
        env("CLAUDE_BASE_URL", defaultLlmBaseUrl(provider))
      ),
      model: env("LLM_MODEL", env("CLAUDE_MODEL", defaultLlmModel(provider))),
    },
    ncm: {
      apiBaseUrl: env("NCM_API_BASE_URL", "http://localhost:3000"),
      uid: env("NCM_UID"),
    },
    fishAudio: {
      apiKey: env("FISH_AUDIO_API_KEY"),
      voiceId: env("FISH_AUDIO_VOICE_ID"),
    },
    openWeather: {
      apiKey: env("OPENWEATHER_API_KEY"),
      city: env("OPENWEATHER_CITY", "Jiangxi"),
    },
    feishu: {
      appId: env("FEISHU_APP_ID"),
      appSecret: env("FEISHU_APP_SECRET"),
    },
  };
}
