import assert from "node:assert/strict";
import test from "node:test";
import {
    buildCodexExecArgs,
    extractCodexAgentMessage,
} from "./codex-cli-client.js";

test("builds a least-privilege Codex OAuth command", () => {
    const args = buildCodexExecArgs("gpt-5.3-codex", "/tmp/claudio-test");

    assert.deepEqual(args.slice(0, 2), ["exec", "--json"]);
    assert.ok(args.includes("--ephemeral"));
    assert.ok(args.includes("--ignore-user-config"));
    assert.ok(args.includes("--ignore-rules"));
    assert.ok(args.includes("read-only"));
    assert.ok(args.includes('forced_login_method="chatgpt"'));
    assert.ok(args.includes("gpt-5.3-codex"));
    assert.equal(args.at(-1), "-");
});

test("extracts completed Codex agent messages", () => {
    assert.equal(
        extractCodexAgentMessage({
            type: "item.completed",
            item: { type: "agent_message", text: "hello" },
        }),
        "hello"
    );
});

test("ignores non-message Codex JSONL events", () => {
    assert.equal(
        extractCodexAgentMessage({
            type: "item.completed",
            item: { type: "command_execution", command: "pwd" },
        }),
        ""
    );
    assert.equal(extractCodexAgentMessage({ type: "turn.completed" }), "");
});
