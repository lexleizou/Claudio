import assert from "node:assert/strict";
import test from "node:test";
import {
  buildLlmRequest,
  extractLlmStreamDelta,
  parseLlmResponse,
  type LlmClientConfig,
} from "./llm-client.js";

const configs: Record<string, LlmClientConfig> = {
  anthropic: {
    provider: "anthropic",
    apiKey: "anthropic-key",
    baseUrl: "https://api.anthropic.com/",
    model: "claude-sonnet-test",
  },
  openai: {
    provider: "openai",
    apiKey: "openai-key",
    baseUrl: "https://api.openai.com",
    model: "gpt-test",
  },
  compatible: {
    provider: "openai-compatible",
    apiKey: "compatible-key",
    baseUrl: "https://example.com/compatible/v1",
    model: "compatible-test",
  },
};

test("builds an Anthropic Messages request", () => {
  const request = buildLlmRequest(configs.anthropic, "system", "user", false);

  assert.equal(request.url, "https://api.anthropic.com/v1/messages");
  assert.equal(request.headers["x-api-key"], "anthropic-key");
  assert.equal(request.headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(request.body, {
    model: "claude-sonnet-test",
    max_tokens: 4096,
    stream: false,
    system: "system",
    messages: [{ role: "user", content: "user" }],
  });
});

test("builds an OpenAI Responses request", () => {
  const request = buildLlmRequest(configs.openai, "system", "user", true);

  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.Authorization, "Bearer openai-key");
  assert.deepEqual(request.body, {
    model: "gpt-test",
    max_output_tokens: 4096,
    stream: true,
    instructions: "system",
    input: "user",
  });
});

test("builds an OpenAI-compatible Chat Completions request without duplicating v1", () => {
  const request = buildLlmRequest(configs.compatible, "system", "user", true);

  assert.equal(request.url, "https://example.com/compatible/v1/chat/completions");
  assert.equal(request.headers.Authorization, "Bearer compatible-key");
  assert.deepEqual(request.body, {
    model: "compatible-test",
    max_tokens: 4096,
    stream: true,
    messages: [
      { role: "system", content: "system" },
      { role: "user", content: "user" },
    ],
  });
});

test("parses non-streaming text from every provider protocol", () => {
  assert.equal(
    parseLlmResponse("anthropic", { content: [{ type: "text", text: "anthropic" }] }),
    "anthropic"
  );
  assert.equal(
    parseLlmResponse("openai", {
      output: [{ content: [{ type: "output_text", text: "openai" }] }],
    }),
    "openai"
  );
  assert.equal(
    parseLlmResponse("openai-compatible", {
      choices: [{ message: { content: "compatible" } }],
    }),
    "compatible"
  );
});

test("extracts streaming text deltas from every provider protocol", () => {
  assert.equal(
    extractLlmStreamDelta("anthropic", {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "a" },
    }),
    "a"
  );
  assert.equal(
    extractLlmStreamDelta("openai", {
      type: "response.output_text.delta",
      delta: "b",
    }),
    "b"
  );
  assert.equal(
    extractLlmStreamDelta("openai-compatible", {
      choices: [{ delta: { content: "c" } }],
    }),
    "c"
  );
});

test("returns empty text for non-text events", () => {
  assert.equal(extractLlmStreamDelta("anthropic", { type: "ping" }), "");
  assert.equal(extractLlmStreamDelta("openai", { type: "response.completed" }), "");
  assert.equal(extractLlmStreamDelta("openai-compatible", { choices: [] }), "");
});
