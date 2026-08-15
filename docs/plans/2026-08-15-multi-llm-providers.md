# Multi-LLM Providers Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Preserve the existing Anthropic integration while adding native OpenAI Responses support and generic OpenAI-compatible Chat Completions support for Codex, Qwen, DeepSeek, and similar providers, without changing any music-provider behavior.

**Architecture:** Extract provider-specific HTTP request/response/SSE handling into a tested `LlmApiClient`. Keep playlist planning, chat prompts, JSON parsing, and fallback behavior in a provider-neutral `LlmService`. Resolve provider credentials from new `llm_*` settings with backward-compatible fallbacks to existing `claude_*` environment variables and database settings.

**Tech Stack:** TypeScript 5.8, Fastify 5, Node.js Fetch/SSE, React 19, Node built-in test runner through `tsx`.

---

### Task 1: Add provider protocol helpers and tests

**Files:**
- Create: `apps/server/src/services/llm-client.ts`
- Create: `apps/server/src/services/llm-client.test.ts`
- Modify: `apps/server/package.json`

**Steps:**
1. Write failing `node:test` cases for Anthropic, OpenAI Responses, and OpenAI-compatible request construction, response parsing, SSE delta parsing, and `/v1` URL normalization.
2. Run `pnpm --filter @ai-radio/server test` and verify the missing implementation fails.
3. Implement `LlmProvider`, `LlmClientConfig`, `buildLlmRequest`, `parseLlmResponse`, `extractLlmStreamDelta`, and `LlmApiClient`.
4. Ensure the client uses a 120-second timeout, parses SSE `data:` lines, never logs credentials, and never writes prompts to temporary files.
5. Re-run tests and commit as `feat: add multi-provider LLM API client`.

### Task 2: Convert the Claude service into a provider-neutral LLM service

**Files:**
- Rename: `apps/server/src/services/claude.service.ts` → `apps/server/src/services/llm.service.ts`
- Modify: `apps/server/src/services/llm.service.ts`
- Modify: `apps/server/src/helpers/plan-enrich.ts`
- Modify: `apps/server/src/services/scheduler.service.ts`

**Steps:**
1. Rename `ClaudeService`, `MockClaudeService`, `ClaudeApiService`, and `ClaudeRawResponse` to provider-neutral names.
2. Replace duplicated Anthropic transport and SSE code with `LlmApiClient.complete` and `LlmApiClient.stream`.
3. Preserve prompts, retries, JSON extraction, playlist transformation, chat output, and fallback behavior.
4. Remove temporary body files, API key-prefix logs, and Anthropic-only log labels.
5. Update dependent imports and scheduler injection naming, type-check, and commit as `refactor: make AI service provider neutral`.

### Task 3: Wire provider-neutral configuration into Fastify

**Files:**
- Modify: `apps/server/src/config.ts`
- Modify: `apps/server/src/index.ts`
- Modify: `apps/server/src/fastify.d.ts`
- Modify: `apps/server/src/routes/dispatch.ts`
- Modify: `apps/server/src/routes/intent.ts`
- Modify: `apps/server/src/routes/plan.ts`

**Steps:**
1. Add `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL` while retaining `CLAUDE_*` aliases.
2. Resolve database `llm_*`, legacy database `claude_*`, new environment variables, and legacy environment variables in that order.
3. Instantiate `ApiLlmService` or `MockLlmService` and rename the Fastify service decoration from `claude` to `llm`.
4. Update the three AI-consuming route modules and health output without changing NCM/TTS/weather behavior.
5. Run server tests and type-check, then commit as `feat: configure selectable AI providers`.

### Task 4: Update settings API and UI safely

**Files:**
- Modify: `apps/server/src/routes/settings.ts`
- Modify: `apps/web/src/pages/SettingsPage.tsx`
- Modify: `apps/web/src/i18n/translations.ts` only if translated labels are needed

**Steps:**
1. Add `llm_api_key` to sensitive settings and ignore a submitted masked placeholder.
2. Change UI auto-save to submit only `{ [key]: value }`, preventing masked credentials from overwriting stored secrets.
3. Replace the Claude-only settings card with Provider, API Key, Base URL, and Model fields for Anthropic, OpenAI, and OpenAI-compatible.
4. Note that provider configuration changes require a server restart.
5. Build the web app and commit as `feat: add multi-provider AI settings`.

### Task 5: Update documentation and run final validation

**Files:**
- Modify: `README.md`
- Create: `docs/plans/2026-08-15-multi-llm-providers.md`
- Migration already committed: `CLAUDE.md` → `AGENTS.md`

**Steps:**
1. Document Anthropic Messages, OpenAI Responses/Codex, OpenAI-compatible Qwen/DeepSeek/gateway configuration, and legacy aliases.
2. Leave all NCM setup and music-provider documentation unchanged.
3. Run `pnpm install --frozen-lockfile`.
4. Run server tests, server type-check/build, and web build.
5. Review `git diff upstream/main...HEAD` and verify no changes to `ncm-server.mjs`, `ncm.service.ts`, or `routes/audio.ts`.
6. Commit documentation as `docs: explain multi-provider AI configuration`.
7. Push `feat/multi-llm-providers` to `lexleizou/Claudio` without modifying `main` or opening a pull request.

## Amendment: Codex uses ChatGPT OAuth

The original wording grouped Codex under OpenAI Responses API keys. The corrected design keeps the standard `openai` Provider on Responses API keys and adds a separate `codex` Provider that:

1. Reuses the local Codex CLI session created by `codex login`.
2. Forces `forced_login_method="chatgpt"` and removes API-key environment variables from the child process.
3. Runs `codex exec --json --ephemeral` in a temporary empty directory with a read-only sandbox.
4. Never reads, copies, returns, or stores `~/.codex/auth.json` or OAuth tokens.
5. Shows `oauth-required` health when the CLI is absent or not logged in with ChatGPT.
6. Leaves all NCM and music implementation files unchanged.
