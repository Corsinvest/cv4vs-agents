/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Newtonsoft.Json.Linq;
using System;
using System.IO;
using System.Linq;
using System.Text;
using Xunit;

namespace Corsinvest.VisualStudio.Agents.Tests;

public class SubagentListTests
{
    private static SessionFixture NewFixture() => SessionFixture.Compact([Jsonl.UserPrompt("u1", "hi")]);

    [Fact]
    public void ListSubagents_reads_every_meta_and_sorts_by_start_then_id()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("b2", new JObject
        {
            ["agentType"] = "fork", ["description"] = "second", ["toolUseId"] = "toolu_b",
            ["spawnDepth"] = 1, ["finished"] = true,
        });
        fx.WriteSubagentMeta("a1", new JObject
        {
            ["agentType"] = "general-purpose", ["description"] = "first", ["toolUseId"] = "toolu_a",
        });
        fx.WriteSubagentMeta("c3", new JObject { ["description"] = "tie" });
        fx.WriteSubagentMeta("d4", new JObject { ["description"] = "tie" });

        // Explicit creation times: the order must not depend on how fast the files were written.
        var t0 = new DateTime(2026, 8, 26, 10, 0, 0, DateTimeKind.Utc);
        File.SetCreationTimeUtc(Path.Combine(fx.SubagentsDir, "agent-a1.jsonl"), t0.AddMinutes(5));
        File.SetCreationTimeUtc(Path.Combine(fx.SubagentsDir, "agent-b2.jsonl"), t0);
        File.SetCreationTimeUtc(Path.Combine(fx.SubagentsDir, "agent-c3.jsonl"), t0.AddMinutes(9));
        File.SetCreationTimeUtc(Path.Combine(fx.SubagentsDir, "agent-d4.jsonl"), t0.AddMinutes(9));

        // The meta is rewritten when the agent ends: its creation time must not be the start.
        File.SetCreationTimeUtc(Path.Combine(fx.SubagentsDir, "agent-b2.meta.json"), t0.AddMinutes(30));

        var list = fx.Manager().ListSubagents(fx.SessionId);

        Assert.Equal(["b2", "a1", "c3", "d4"], Array.ConvertAll(list, a => a.AgentId));
        var b2 = list[0];
        Assert.Equal("second", b2.Description);
        Assert.Equal("toolu_b", b2.ToolUseId);
        Assert.Equal("fork", b2.AgentType);
        Assert.Equal(1, b2.SpawnDepth);
        Assert.True(b2.Finished);
        Assert.Null(b2.ParentAgentId);
        Assert.Equal(t0.ToString("o", System.Globalization.CultureInfo.InvariantCulture), b2.StartedAt);
        Assert.NotEqual("", b2.UpdatedAt);
        Assert.False(list[1].Finished);
    }

    [Fact]
    public void ListSubagents_keeps_parentAgentId_for_a_grandchild()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a2", new JObject { ["spawnDepth"] = 2, ["parentAgentId"] = "a1" });

        var list = fx.Manager().ListSubagents(fx.SessionId);

        var only = Assert.Single(list);
        Assert.Equal("a1", only.ParentAgentId);
        Assert.Equal(2, only.SpawnDepth);
    }

    [Fact]
    public void ListSubagents_skips_a_malformed_meta_and_returns_the_rest()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("ok", new JObject { ["description"] = "fine" }, withTranscript: false);
        File.WriteAllText(Path.Combine(fx.SubagentsDir, "agent-bad.meta.json"), "{not json",
            new UTF8Encoding(false));

        var list = fx.Manager().ListSubagents(fx.SessionId);

        var only = Assert.Single(list);
        Assert.Equal("ok", only.AgentId);
        Assert.Equal("", only.UpdatedAt);
    }

    private static string AssistantLine(string id, int input, int cacheCreate, int cacheRead, int output,
                                        bool spaced = false)
    {
        var line = new JObject
        {
            ["type"] = "assistant",
            ["isSidechain"] = true,
            ["message"] = new JObject
            {
                ["id"] = id, ["role"] = "assistant",
                ["content"] = new JArray(new JObject { ["type"] = "text", ["text"] = "done" }),
                ["usage"] = new JObject
                {
                    ["input_tokens"] = input, ["cache_creation_input_tokens"] = cacheCreate,
                    ["cache_read_input_tokens"] = cacheRead, ["output_tokens"] = output,
                },
            },
        }.ToString(Newtonsoft.Json.Formatting.None);
        return spaced ? line.Replace("\":", "\": ") : line;
    }

    private const string ToolResultLine =
        "{\"type\":\"user\",\"isSidechain\":true,\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t\",\"content\":\"ok\"}]}}";

    private static void WriteTranscript(SessionFixture fx, string agentId, params string[] lines)
        => File.WriteAllText(Path.Combine(fx.SubagentsDir, $"agent-{agentId}.jsonl"),
            string.Join("\n", lines) + "\n", new UTF8Encoding(false));

    [Fact]
    public void ListSubagents_takes_the_tokens_of_the_last_assistant_message_of_a_finished_agent()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["finished"] = true });
        // The last assistant line, not the sum: the figure the CLI puts on the Agent's result.
        WriteTranscript(fx, "a1",
            AssistantLine("m1", 5, 100, 1000, 20),
            ToolResultLine,
            AssistantLine("m2", 2, 300, 2000, 40),
            ToolResultLine);

        var only = Assert.Single(fx.Manager().ListSubagents(fx.SessionId));

        Assert.Equal(2342L, only.Tokens);
    }

    [Fact]
    public void ListSubagents_reads_the_tokens_through_a_space_after_the_colon()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["finished"] = true });
        WriteTranscript(fx, "a1", AssistantLine("m1", 1, 2, 3, 4, spaced: true));

        Assert.Equal(10L, Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);
    }

    [Fact]
    public void ListSubagents_reads_the_tokens_when_the_message_comes_before_the_line_type()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["finished"] = true });
        // The CLI's own order for a sub-agent line: "message" (with "type":"message") first.
        WriteTranscript(fx, "a1",
            "{\"parentUuid\":\"p\",\"isSidechain\":true,\"message\":{\"type\":\"message\",\"role\":\"assistant\","
            + "\"usage\":{\"input_tokens\":2,\"cache_creation_input_tokens\":4734,\"cache_read_input_tokens\":50901,\"output_tokens\":53}},"
            + "\"type\":\"assistant\"}",
            ToolResultLine);

        Assert.Equal(55690L, Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);
    }

    [Fact]
    public void ListSubagents_marks_an_agent_the_user_stopped()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["stoppedByUser"] = true });
        fx.WriteSubagentMeta("a2", new JObject { ["finished"] = true });

        var list = fx.Manager().ListSubagents(fx.SessionId);
        Assert.True(list.Single(s => s.AgentId == "a1").Stopped);
        Assert.False(list.Single(s => s.AgentId == "a2").Stopped);
    }

    [Fact]
    public void ListSubagents_has_no_tokens_for_an_unfinished_agent()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject());
        WriteTranscript(fx, "a1", AssistantLine("m1", 1, 2, 3, 4));

        Assert.Null(Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);
    }

    [Fact]
    public void ListSubagents_has_no_tokens_when_the_last_assistant_line_is_cut()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["finished"] = true });
        var last = AssistantLine("m2", 1, 1, 1, 1);
        // An earlier, complete line must not stand in for the last one: it would understate.
        WriteTranscript(fx, "a1", AssistantLine("m1", 1, 2, 3, 4), last.Substring(0, last.Length - 10));

        Assert.Null(Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);
    }

    [Fact]
    public void ListSubagents_has_no_tokens_without_an_assistant_line_or_a_transcript()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["finished"] = true });
        WriteTranscript(fx, "a1", ToolResultLine);
        fx.WriteSubagentMeta("a2", new JObject { ["finished"] = true }, withTranscript: false);
        fx.WriteSubagentMeta("a3", new JObject { ["finished"] = true });

        var list = fx.Manager().ListSubagents(fx.SessionId);

        Assert.All(list, a => Assert.Null(a.Tokens));
        Assert.Equal(3, list.Length);
    }

    [Fact]
    public void ListSubagents_reads_a_finished_transcript_again_only_once_it_is_rewritten()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["finished"] = true });
        WriteTranscript(fx, "a1", AssistantLine("m1", 1, 2, 3, 4));
        var path = Path.Combine(fx.SubagentsDir, "agent-a1.jsonl");
        var stamp = new DateTime(2026, 8, 26, 10, 0, 0, DateTimeKind.Utc);
        File.SetLastWriteTimeUtc(path, stamp);
        Assert.Equal(10L, Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);

        // New content under the same stamp, read by another manager (the handler builds one per
        // request): the cached figure stands.
        WriteTranscript(fx, "a1", AssistantLine("m1", 10, 20, 30, 40));
        File.SetLastWriteTimeUtc(path, stamp);
        Assert.Equal(10L, Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);

        File.SetLastWriteTimeUtc(path, stamp.AddMinutes(1));
        Assert.Equal(100L, Assert.Single(fx.Manager().ListSubagents(fx.SessionId)).Tokens);
    }

    [Fact]
    public void ListSubagents_returns_empty_when_the_folder_is_missing()
    {
        using var fx = NewFixture();

        Assert.Empty(fx.Manager().ListSubagents(fx.SessionId));
    }

    [Fact]
    public void ListSubagents_rejects_an_unsafe_session_id()
    {
        using var fx = NewFixture();
        fx.WriteSubagentMeta("a1", new JObject { ["description"] = "x" });

        Assert.Empty(fx.Manager().ListSubagents("..\\x"));
    }
}
