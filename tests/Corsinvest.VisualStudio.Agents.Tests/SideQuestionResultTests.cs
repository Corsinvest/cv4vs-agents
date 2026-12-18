/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Core.Client;
using Newtonsoft.Json.Linq;
using Xunit;

namespace Corsinvest.VisualStudio.Agents.Tests;

/// <summary>What the WebView gets from a side_question answer. Shapes from the 2.1.352 wire
/// (probe 2026-12-18); refusal_fallback from the SDK types, never seen on the wire.</summary>
public class SideQuestionResultTests
{
    [Fact]
    public void FromControlResponse_Answer()
    {
        var r = SideQuestionResult.FromControlResponse(JObject.Parse("""{"response":"PONG","synthetic":false}"""));
        Assert.Equal("PONG", r.Response);
        Assert.False(r.Synthetic);
        Assert.Null(r.FallbackNotice);
        Assert.Null(r.Error);
    }

    [Fact]
    public void FromControlResponse_Null()
    {
        var r = SideQuestionResult.FromControlResponse(JObject.Parse("""{"response":null}"""));
        Assert.Null(r.Response);
        Assert.Null(r.Error);
    }

    [Fact]
    public void FromControlResponse_RefusalFallback()
    {
        var r = SideQuestionResult.FromControlResponse(JObject.Parse(
            """{"response":"x","synthetic":true,"refusal_fallback":{"original_model":"a","fallback_model":"b","content":"Answered by b"}}"""));
        Assert.True(r.Synthetic);
        Assert.Equal("Answered by b", r.FallbackNotice);
    }

    [Fact]
    public void FromControlResponse_MissingSynthetic()
        => Assert.False(SideQuestionResult.FromControlResponse(JObject.Parse("""{"response":"x"}""")).Synthetic);
}
