/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Newtonsoft.Json.Linq;
using System;
using System.IO;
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
