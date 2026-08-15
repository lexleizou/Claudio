import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LlmTextClient } from "./llm-client.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 180_000;
const AUTH_TIMEOUT_MS = 10_000;

export interface CodexCliConfig {
    command?: string;
    model: string;
    timeoutMs?: number;
}

export interface CodexOAuthStatus {
    available: boolean;
    authenticated: boolean;
    detail: string;
}

function oauthOnlyEnv(): NodeJS.ProcessEnv {
    const {
        OPENAI_API_KEY: _openAiApiKey,
        CODEX_API_KEY: _codexApiKey,
        CODEX_ACCESS_TOKEN: _codexAccessToken,
        ...environment
    } = process.env;
    return environment;
}

export function buildCodexExecArgs(model: string, workingDirectory: string): string[] {
    return [
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "-c",
        'forced_login_method="chatgpt"',
        "-C",
        workingDirectory,
        "-m",
        model,
        "-",
    ];
}

export function extractCodexAgentMessage(event: unknown): string {
    if (!event || typeof event !== "object") return "";
    const data = event as Record<string, unknown>;
    if (data.type !== "item.completed") return "";

    const item = data.item;
    if (!item || typeof item !== "object") return "";
    const typedItem = item as Record<string, unknown>;
    if (typedItem.type !== "agent_message") return "";
    return typeof typedItem.text === "string" ? typedItem.text : "";
}

export class CodexCliClient implements LlmTextClient {
    private readonly command: string;
    private readonly model: string;
    private readonly timeoutMs: number;

    constructor(config: CodexCliConfig) {
        this.command = config.command || "codex";
        this.model = config.model;
        this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    }

    static async checkOAuth(command = "codex"): Promise<CodexOAuthStatus> {
        try {
            const { stdout, stderr } = await execFileAsync(
                command,
                ["login", "-c", 'forced_login_method="chatgpt"', "status"],
                {
                    env: oauthOnlyEnv(),
                    timeout: AUTH_TIMEOUT_MS,
                    maxBuffer: 64 * 1024,
                }
            );
            const detail = `${stdout}${stderr}`.trim();
            return {
                available: true,
                authenticated: /logged in using chatgpt/i.test(detail),
                detail,
            };
        } catch (error) {
            const candidate = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
            const detail = `${candidate.stdout ?? ""}${candidate.stderr ?? ""}`.trim()
                || candidate.message;
            return {
                available: candidate.code !== "ENOENT",
                authenticated: false,
                detail,
            };
        }
    }

    static async startOAuthLogin(command = "codex"): Promise<number | undefined> {
        return new Promise((resolve, reject) => {
            const child = spawn(
                command,
                ["login", "-c", 'forced_login_method="chatgpt"'],
                {
                    env: oauthOnlyEnv(),
                    detached: false,
                    stdio: "ignore",
                }
            );
            child.once("error", reject);
            child.once("spawn", () => {
                child.unref();
                resolve(child.pid);
            });
        });
    }

    async complete(systemPrompt: string, userMessage: string): Promise<string> {
        return this.stream(systemPrompt, userMessage, () => {});
    }

    async stream(
        systemPrompt: string,
        userMessage: string,
        onChunk: (text: string) => void
    ): Promise<string> {
        const workingDirectory = await mkdtemp(join(tmpdir(), "claudio-codex-"));
        try {
            return await this.run(
                `${systemPrompt}\n\n【当前请求】\n${userMessage}\n\n不要使用工具，只输出请求要求的最终内容。`,
                workingDirectory,
                onChunk
            );
        } finally {
            await rm(workingDirectory, { recursive: true, force: true });
        }
    }

    private async run(
        prompt: string,
        workingDirectory: string,
        onChunk: (text: string) => void
    ): Promise<string> {
        const child = spawn(
            this.command,
            buildCodexExecArgs(this.model, workingDirectory),
            {
                env: oauthOnlyEnv(),
                stdio: ["pipe", "pipe", "pipe"],
            }
        );

        let stderr = "";
        let timedOut = false;
        child.stderr.on("data", (chunk: Buffer) => {
            stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8_192);
        });

        const exitPromise = new Promise<number | null>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", resolve);
        });

        let forceKillTimeout: NodeJS.Timeout | undefined;
        const timeout = setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            forceKillTimeout = setTimeout(() => child.kill("SIGKILL"), 5_000);
            forceKillTimeout.unref();
        }, this.timeoutMs);
        timeout.unref();

        child.stdin.on("error", () => {
            // The process error/exit path below reports the actionable failure.
        });
        child.stdin.end(prompt);

        let buffer = "";
        let fullText = "";
        const processLine = (line: string) => {
            const serialized = line.trim();
            if (!serialized) return;
            try {
                const text = extractCodexAgentMessage(JSON.parse(serialized) as unknown);
                if (text) {
                    fullText += text;
                    onChunk(text);
                }
            } catch {
                // Ignore non-JSON diagnostics; Codex writes official JSONL events to stdout.
            }
        };

        for await (const chunk of child.stdout) {
            buffer += Buffer.from(chunk).toString("utf8");
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            for (const line of lines) processLine(line);
        }
        if (buffer) processLine(buffer);

        const exitCode = await exitPromise.finally(() => {
            clearTimeout(timeout);
            if (forceKillTimeout) clearTimeout(forceKillTimeout);
        });
        if (timedOut) {
            throw new Error(`Codex CLI timed out after ${this.timeoutMs}ms`);
        }
        if (exitCode !== 0) {
            throw new Error(`Codex CLI exited with code ${exitCode}: ${stderr.trim().slice(-1_000)}`);
        }
        if (!fullText) {
            throw new Error(`Codex CLI returned no agent message: ${stderr.trim().slice(-1_000)}`);
        }
        return fullText;
    }
}
