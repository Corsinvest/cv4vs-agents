/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Core.Client;
using Newtonsoft.Json.Linq;
using Xunit;

namespace Corsinvest.VisualStudio.Agents.Tests;

/// <summary>The CLI's answer to get_task_output, as a background shell's detail reads it: the tail
/// of the command's output, snake_case on the wire (probe, CLI 2.1.353).</summary>
public class TaskOutputTests
{
    [Fact]
    public void ParseTaskOutput_maps_snake_case_wire()
    {
        var r = ClaudeClient.ParseTaskOutput(JObject.Parse(
            """{"output":"line 9\n","total_bytes":108908,"truncated":true,"task_id":"beza22aku"}"""));
        Assert.Equal("beza22aku", r.TaskId);
        Assert.Equal("line 9\n", r.Output);
        Assert.Equal(108908, r.TotalBytes);
        Assert.True(r.Truncated);
    }

    /// <summary>A command that has printed nothing yet: an answer, not a failure.</summary>
    [Fact]
    public void ParseTaskOutput_empty_output_is_valid()
        => Assert.Equal("", ClaudeClient.ParseTaskOutput(JObject.Parse(
            """{"output":"","total_bytes":0,"truncated":false,"task_id":"x"}""")).Output);

    [Fact]
    public void ParseTaskOutput_without_output_is_null()
        => Assert.Null(ClaudeClient.ParseTaskOutput(JObject.Parse("""{"task_id":"x"}""")));

    [Fact]
    public void ParseTaskOutput_of_null_is_null()
        => Assert.Null(ClaudeClient.ParseTaskOutput(null));
}

/// <summary>The session's tokens from a result's modelUsage: cumulative for the process, one entry
/// per model (probe, CLI 2.1.353). Cache reads are kept apart: they re-read the same context every
/// turn and would swamp the figure.</summary>
public class SessionTokensTests
{
    [Fact]
    public void ParseSessionTokens_sums_every_model()
    {
        var t = ClaudeClient.ParseSessionTokens(JObject.Parse("""
            {"claude-opus-5-5":{"inputTokens":100,"outputTokens":20,"cacheReadInputTokens":5000,"cacheCreationInputTokens":300},
             "claude-haiku-5-5":{"inputTokens":1206,"outputTokens":22,"cacheReadInputTokens":0,"cacheCreationInputTokens":46253}}
            """));
        Assert.Equal(1306, t.Input);
        Assert.Equal(42, t.Output);
        Assert.Equal(46553, t.CacheWrite);
        Assert.Equal(5000, t.CacheRead);
    }

    [Fact]
    public void ParseSessionTokens_of_nothing_is_null()
    {
        Assert.Null(ClaudeClient.ParseSessionTokens(null));
        Assert.Null(ClaudeClient.ParseSessionTokens(new JObject()));
    }

    /// <summary>A field the CLI leaves out counts as zero, not as a failure.</summary>
    [Fact]
    public void ParseSessionTokens_missing_fields_are_zero()
        => Assert.Equal(7, ClaudeClient.ParseSessionTokens(JObject.Parse("""{"m":{"outputTokens":7}}""")).Output);
}
