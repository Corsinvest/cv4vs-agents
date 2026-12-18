/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Contracts;
using Newtonsoft.Json.Linq;

namespace Corsinvest.VisualStudio.Agents.Core.Client;

/// <summary>The payload of a successful side_question control_response, as the WebView takes it.</summary>
internal static class SideQuestionResult
{
    public static SideQuestionResponse FromControlResponse(JObject response) => new()
    {
        Response = response?["response"]?.Type == JTokenType.String ? (string)response["response"] : null,
        Synthetic = response?["synthetic"]?.Type == JTokenType.Boolean && (bool)response["synthetic"],
        FallbackNotice = response?["refusal_fallback"]?["content"]?.Type == JTokenType.String
            ? (string)response["refusal_fallback"]["content"]
            : null,
    };
}
