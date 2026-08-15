export type LlmApiProvider = "anthropic" | "openai" | "openai-compatible";
export type LlmProvider = LlmApiProvider | "codex";

export interface LlmTextClient {
  complete(systemPrompt: string, userMessage: string): Promise<string>;
  stream(
    systemPrompt: string,
    userMessage: string,
    onChunk: (text: string) => void
  ): Promise<string>;
}

export interface LlmClientConfig {
  provider: LlmApiProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface LlmHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type FetchLike = typeof fetch;

const MAX_OUTPUT_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 120_000;

function joinApiPath(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "");
  if (!normalizedBase) {
    throw new Error("LLM base URL is required");
  }

  if (normalizedBase.endsWith("/v1") && path.startsWith("/v1/")) {
    return `${normalizedBase}${path.slice(3)}`;
  }
  return `${normalizedBase}${path}`;
}

export function buildLlmRequest(
  config: LlmClientConfig,
  systemPrompt: string,
  userMessage: string,
  stream: boolean
): LlmHttpRequest {
  const commonHeaders = { "Content-Type": "application/json" };

  if (config.provider === "anthropic") {
    return {
      url: joinApiPath(config.baseUrl, "/v1/messages"),
      headers: {
        ...commonHeaders,
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: {
        model: config.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        stream,
        system: systemPrompt,
        messages: [{ role: "user", content: userMessage }],
      },
    };
  }

  if (config.provider === "openai") {
    return {
      url: joinApiPath(config.baseUrl, "/v1/responses"),
      headers: {
        ...commonHeaders,
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: {
        model: config.model,
        max_output_tokens: MAX_OUTPUT_TOKENS,
        stream,
        instructions: systemPrompt,
        input: userMessage,
      },
    };
  }

  return {
    url: joinApiPath(config.baseUrl, "/v1/chat/completions"),
    headers: {
      ...commonHeaders,
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: {
      model: config.model,
      max_tokens: MAX_OUTPUT_TOKENS,
      stream,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
    },
  };
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

export function parseLlmResponse(provider: LlmApiProvider, payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const data = payload as Record<string, unknown>;

  if (provider === "anthropic") {
    return textFromContent(data.content);
  }

  if (provider === "openai") {
    if (typeof data.output_text === "string") return data.output_text;
    if (!Array.isArray(data.output)) return "";

    return data.output
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        return textFromContent((item as { content?: unknown }).content);
      })
      .join("");
  }

  const choices = data.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return "";
  const message = (choices[0] as { message?: unknown }).message;
  if (!message || typeof message !== "object") return "";
  return textFromContent((message as { content?: unknown }).content);
}

export function extractLlmStreamDelta(provider: LlmApiProvider, event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const data = event as Record<string, unknown>;

  if (provider === "anthropic") {
    if (data.type !== "content_block_delta") return "";
    const delta = data.delta;
    if (!delta || typeof delta !== "object") return "";
    const text = (delta as { text?: unknown }).text;
    return typeof text === "string" ? text : "";
  }

  if (provider === "openai") {
    if (data.type !== "response.output_text.delta") return "";
    return typeof data.delta === "string" ? data.delta : "";
  }

  const choices = data.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return "";
  const delta = (choices[0] as { delta?: unknown }).delta;
  if (!delta || typeof delta !== "object") return "";
  return textFromContent((delta as { content?: unknown }).content);
}

export class LlmApiClient implements LlmTextClient {
  constructor(
    private readonly config: LlmClientConfig,
    private readonly fetchImpl: FetchLike = fetch
  ) {}

  async complete(systemPrompt: string, userMessage: string): Promise<string> {
    const request = buildLlmRequest(this.config, systemPrompt, userMessage, false);
    const response = await this.send(request);
    const payload = await response.json() as unknown;
    return parseLlmResponse(this.config.provider, payload);
  }

  async stream(
    systemPrompt: string,
    userMessage: string,
    onChunk: (text: string) => void
  ): Promise<string> {
    const request = buildLlmRequest(this.config, systemPrompt, userMessage, true);
    const response = await this.send(request);
    const reader = response.body?.getReader();
    if (!reader) throw new Error(`${this.config.provider} returned no response body`);

    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const serialized = trimmed.slice(5).trim();
      if (!serialized || serialized === "[DONE]") return;

      try {
        const event = JSON.parse(serialized) as unknown;
        const text = extractLlmStreamDelta(this.config.provider, event);
        if (text) {
          fullText += text;
          onChunk(text);
        }
      } catch {
        // Ignore malformed or non-JSON SSE events and continue the stream.
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    }

    buffer += decoder.decode();
    if (buffer) processLine(buffer);
    return fullText;
  }

  private async send(request: LlmHttpRequest): Promise<Response> {
    const response = await this.fetchImpl(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(
        `${this.config.provider} API ${response.status}: ${errorBody.substring(0, 500)}`
      );
    }

    return response;
  }
}
