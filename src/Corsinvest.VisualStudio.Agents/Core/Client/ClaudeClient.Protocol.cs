/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Helpers;
using Newtonsoft.Json.Linq;
using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Core.Client;

/// <summary>
/// ClaudeClient, wire side: the control-protocol internals (request/response
/// correlation, timeouts, id minting) and the incoming NDJSON dispatcher that
/// routes each line (control responses/requests, MCP messages, assistant/user/
/// stream/result/rate-limit events) to handlers. The public API, lifecycle, and
/// process management live in ClaudeClient.cs.
/// </summary>
internal sealed partial class ClaudeClient
{
    private static readonly TimeSpan DefaultRequestTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan InitializeTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan LongRunningTimeout = TimeSpan.FromMinutes(5);

    private static TimeSpan TimeoutFor(string subtype)
        => subtype switch
        {
            "initialize" => InitializeTimeout,
            // The gauge asks for this as the pane opens, which is exactly when the CLI is busiest:
            // resuming a large session it answers nothing for tens of seconds, then drains its
            // queue at once. Ten seconds lost the answer to a request the CLI did go on to serve.
            // Safe to wait on: it reads, changes nothing, and an empty gauge is the only cost.
            "get_context_usage" => InitializeTimeout,
            "generate_session_title" => LongRunningTimeout,
            "rewind_files" => LongRunningTimeout,
            _ => DefaultRequestTimeout,
        };

    /// <summary>
    /// Send a typed control_request. <paramref name="extra"/> can be a
    /// <see cref="JObject"/> or any anonymous/POCO object; it gets merged
    /// flat into the `request` envelope alongside the mandatory `subtype`.
    /// </summary>
    private Task<JObject> SendControlRequestAsync(string subtype, object extra, TimeSpan? timeout = null)
        => SendControlRequestAsync(subtype, extra, timeout, out _);

    /// <summary>As above, also handing back the request_id, for a control_cancel_request later.</summary>
    private Task<JObject> SendControlRequestAsync(string subtype, object extra, TimeSpan? timeout, out string requestId)
    {
        requestId = null;
        // One read of the field, then work off the local: a respawn between the check and the
        // write would otherwise register the pending request against one transport and send it
        // down another, leaving the caller to wait out the timeout for an answer nobody heard.
        var transport = _transport;
        if (!transport.IsRunning) { return Task.FromException<JObject>(new InvalidOperationException("CLI not running")); }

        var id = NextRequestId();
        requestId = id;
        var tcs = new TaskCompletionSource<JObject>();
        _pending[id] = tcs;

        var request = new JObject { ["subtype"] = subtype };
        if (extra != null)
        {
            var extraObj = extra as JObject ?? JObject.FromObject(extra);
            foreach (var prop in extraObj.Properties()) { request[prop.Name] = prop.Value; }
        }

        transport.Write(new
        {
            type = "control_request",
            request_id = id,
            request,
        });

        var to = timeout ?? TimeoutFor(subtype);
        _ = Task.Delay(to).ContinueWith(_ =>
        {
            if (_pending.TryRemove(id, out var pending))
            {
                pending.TrySetException(new TimeoutException($"control_request {subtype} timed out after {to.TotalSeconds:0}s"));
            }
        });

        return tcs.Task;
    }

    private void SendControlResponse(string requestId, bool success, object response = null, string error = null)
    {
        var transport = _transport;
        if (!transport.IsRunning) { return; }

        transport.Write(new
        {
            type = "control_response",
            response = success
                ? (object)new
                {
                    subtype = "success",
                    request_id = requestId,
                    response = response ?? new { }
                }
                : new
                {
                    subtype = "error",
                    request_id = requestId,
                    error = error ?? "error"
                },
        });
    }

    private string NextRequestId()
    {
        var n = Interlocked.Increment(ref _requestCounter);
        // GUID suffix (first 8 hex chars) for uniqueness: just a correlation id, no crypto needed.
        return $"req_{n}_{Guid.NewGuid():N}".Substring(0, $"req_{n}_".Length + 8);
    }

    private void HandleLine(JObject obj)
    {
        var type = obj.Val("type", "");
        // subtype lives at top level (system) or nested under `request` (control_request); log whichever exists.
        var subtype = obj.Val("subtype", "") is { Length: > 0 } s
                        ? s
                        : (obj["request"] as JObject).Val("subtype", "");

        _log.Trace(() => $"[CLI line] type={type}{(string.IsNullOrEmpty(subtype) ? "" : $" subtype={subtype}")}");

        // Anything but an answer to something WE asked proves the CLI is working. The status bar
        // polls get_usage on the live process every minute, so counting those would make a wedged
        // CLI look busy forever.
        if (type != ClientMessages.Type.ControlResponse) { ActivityObserved?.Invoke(this, EventArgs.Empty); }

        switch (type)
        {
            case ClientMessages.Type.ControlResponse: HandleControlResponse(obj); break;
            case ClientMessages.Type.ControlRequest: HandleIncomingControlRequest(obj); break;
            case ClientMessages.Type.ControlCancelRequest: HandleCancelRequest(obj); break;
            case ClientMessages.Type.System: HandleSystem(obj); break;
            case ClientMessages.Type.Assistant: HandleAssistant(obj); break;
            case ClientMessages.Type.User: HandleUser(obj); break;
            case ClientMessages.Type.Result: HandleResult(obj); break;
            case ClientMessages.Type.RateLimitEvent: HandleRateLimit(obj); break;
            case ClientMessages.Type.StreamEvent: HandleStreamEvent(obj); break;
            case ClientMessages.Type.ToolProgress: HandleToolProgress(obj); break;
            case ClientMessages.Type.PromptSuggestion:
                if (obj.Val("suggestion") is { Length: > 0 } suggestion) { PromptSuggestionReceived?.Invoke(this, suggestion); }
                break;
            case ClientMessages.Type.ConversationReset:
                ConversationReset?.Invoke(this, obj.Val("new_conversation_id"));
                break;
            case ClientMessages.Type.CommandLifecycle:
                if (PromptQueue.TryParseLifecycle(obj, out var promptUuid, out var promptState))
                {
                    PromptLifecycleChanged?.Invoke(this, new PromptLifecycleEventArgs { Uuid = promptUuid, State = promptState });
                }
                break;
            default: _log.Trace(() => $"[unhandled] type={type}"); break;
        }
    }

    private void HandleControlResponse(JObject obj)
    {
        if (obj["response"] is not JObject resp) { return; }
        var rid = resp.Val("request_id");
        if (string.IsNullOrEmpty(rid)) { return; }

        if (!_pending.TryRemove(rid, out var tcs)) { return; }

        var sub = resp.Val("subtype", "");
        if (sub == "success")
        {
            tcs.TrySetResult(resp["response"] as JObject ?? []);
        }
        else
        {
            tcs.TrySetException(new Exception(resp.Val("error", "control_request failed")));
        }
    }

    private void HandleIncomingControlRequest(JObject obj)
    {
        var rid = obj.Val("request_id");
        var req = obj["request"] as JObject;
        var sub = req.Val("subtype", "");
        if (string.IsNullOrEmpty(rid) || req == null) { return; }

        switch (sub)
        {
            case ClientMessages.ControlSubtype.CanUseTool:
                {
                    var toolUseId = req.Val("tool_use_id", "");
                    var toolName = req.Val("tool_name", "");
                    var input = req["input"] as JObject;
                    if (!string.IsNullOrEmpty(toolUseId)) { _toolRequestIds[toolUseId] = new PendingToolRequest(rid, toolName, input); }
                    ToolPermissionRequested?.Invoke(this, new ToolPermissionRequestEventArgs
                    {
                        RequestId = rid,
                        ToolUseId = toolUseId,
                        ToolName = toolName,
                        Input = input,
                        BlockedPath = req.Val("blocked_path"),
                        PermissionSuggestions = req["permission_suggestions"] as JArray,
                    });
                    break;
                }

            case ClientMessages.ControlSubtype.HookCallback:
                HookCallbackRequested?.Invoke(this, new HookCallbackEventArgs
                {
                    RequestId = rid,
                    CallbackId = req.Val("callback_id", ""),
                    ToolUseId = req.Val("tool_use_id"),
                    Input = req["input"],
                });
                break;

            case ClientMessages.ControlSubtype.McpMessage:
                // The CLI is calling a tool on our in-process SDK MCP server (the
                // chat's IDE channel). `request.message` is a JSON-RPC message; we
                // serve it via the dispatcher and reply with { mcp_response }.
                HandleMcpMessage(rid, req);
                break;

            case ClientMessages.ControlSubtype.Elicitation:
                // An MCP server asks the user for structured input (form) or to open a URL (OAuth).
                // We have no elicitation UI, so we decline cleanly with {action:"decline"}: a
                // decline is the protocol's expected "unsupported" answer; an error would be a bug.
                // Warn (not silent): from the user's side an MCP action silently didn't happen;
                // this line is the only trace of why (e.g. an MCP login that never prompts).
                _log.Warn($"[client] elicitation from MCP server '{req.Val("mcp_server_name", "?")}' declined: no elicitation UI");
                SendControlResponse(rid, success: true, response: new { action = "decline" });
                break;

            default:
                // Unknown subtype: respond with error so CLI doesn't hang.
                SendControlResponse(rid, success: false, error: $"unknown subtype: {sub}");
                break;
        }
    }

    /// <summary>The CLI aborts one of its own in-flight control_requests to us (top-level
    /// `request_id`), typically a can_use_tool whose turn was interrupted/superseded. No response
    /// is expected; we just drop the matching UI (the permission banner) so it doesn't hang.</summary>
    private void HandleCancelRequest(JObject obj)
    {
        var rid = obj.Val("request_id");
        if (string.IsNullOrEmpty(rid)) { return; }
        // The permission banner is keyed by tool_use_id in the WebView; map the cancelled
        // request_id back to it (the same map RespondToToolPermission uses to answer).
        var toolUseId = _toolRequestIds.FirstOrDefault(kv => kv.Value.RequestId == rid).Key;
        if (!string.IsNullOrEmpty(toolUseId))
        {
            _toolRequestIds.TryRemove(toolUseId, out _);
            ToolPermissionCancelled?.Invoke(this, new ToolPermissionCancelledEventArgs { ToolUseId = toolUseId });
        }
        // If it was one of our own pending control_requests, fault it so the awaiter unblocks.
        if (_pending.TryRemove(rid, out var tcs))
        {
            tcs.TrySetException(new OperationCanceledException("control_request cancelled by CLI"));
        }
    }

    /// <summary>Serve an inbound `mcp_message` (CLI → us) via the in-process MCP
    /// dispatcher and reply with the JSON-RPC result wrapped in `mcp_response`.
    /// Fire-and-forget: the dispatcher is async, so we respond when it completes.</summary>
    private void HandleMcpMessage(string rid, JObject req)
    {
        var handler = McpMessageHandler;
        var message = req["message"];
        if (handler == null || message == null)
        {
            SendControlResponse(rid, success: false, error: "no MCP server registered");
            return;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                var responseJson = await handler(message.ToString(Newtonsoft.Json.Formatting.None));
                // A null response means a JSON-RPC notification (no reply expected),
                // but mcp_message always wants a response envelope: send an empty one.
                var mcpResponse = string.IsNullOrEmpty(responseJson)
                    ? (object)new { }
                    : JObject.Parse(responseJson);
                SendControlResponse(rid, success: true, response: new { mcp_response = mcpResponse });
            }
            catch (Exception ex)
            {
                _log.LogException("ClaudeClient.HandleMcpMessage", ex);
                SendControlResponse(rid, success: false, error: ex.Message);
            }
        });
    }

    private void HandleInit(JObject obj)
    {
        var sid = obj.Val("session_id");
        if (!string.IsNullOrEmpty(sid) && sid != SessionId)
        {
            SessionId = sid;
            SessionIdChanged?.Invoke(this, sid);
        }

        // Only the FIRST init of a process gets to correct the working directory. `cwd` reports
        // where the process is NOW, and a Bash `cd` moves it, while the session's .jsonl stays in
        // the folder derived from where it was launched, so every later init would point the
        // respawn options at a directory the CLI never writes to. The first one still earns its
        // read: it is the CLI's own answer about the directory it was given (a canonicalized
        // symlink, say), and no tool call has run yet to have moved it.
        if (_initCwdPending)
        {
            _initCwdPending = false;
            var cwd = obj.Val("cwd");
            if (!string.IsNullOrEmpty(cwd) && Directory.Exists(cwd) && cwd != WorkingDirectory)
            {
                _log.Debug(() => $"[client] working directory from init: '{WorkingDirectory}' -> '{cwd}'");
                WorkingDirectory = cwd;
            }
        }

        var model = obj.Val("model");
        if (!string.IsNullOrEmpty(model)) { Model = model; }
        // The first word the CLI says about the mode it is really in. It can differ from the one
        // asked for at launch (a mode the model doesn't support falls back to default), and the
        // selector must not keep showing the request.
        var mode = obj.Val("permissionMode");
        if (!string.IsNullOrEmpty(mode) && mode != PermissionMode)
        {
            _log.Debug(() => $"[client] permission mode from init: {PermissionMode} → {mode}");
            PermissionMode = mode;
            PermissionModeChanged?.Invoke(this, mode);
        }

        Initialized?.Invoke(this, new InitializedEventArgs
        {
            SessionId = SessionId,
            WorkingDirectory = WorkingDirectory,
            Model = Model,
            PermissionMode = PermissionMode,
            FastModeState = obj.Val("fast_mode_state", "off"),
        });
    }

    /// <summary>Every `system` message, sorted by subtype in one place. `init` is the client's own
    /// business and stops here; everything else is read for the state this class owns and then
    /// passed on: a pane shouldn't have to remember to tell the client what the client's own
    /// model is.</summary>
    private void HandleSystem(JObject obj)
    {
        switch (obj.Val("subtype", ""))
        {
            case ClientMessages.SystemSubtype.Init:
                HandleInit(obj);
                return;

            case ClientMessages.SystemSubtype.ControlRequestProgress:
                _log.Trace(() => $"[client] control_request_progress {obj.Val("request_id")} {obj.Val("status")}");
                return;

            // The model refused on safety grounds and the CLI switched to another one, and the
            // swap is persistent for the session, not a one-turn detour (sdk.d.ts:3989). `Model`
            // follows the CLI everywhere else (it only advances once `set_model` is acked, and
            // init reads it back), so it follows here too: leaving it behind would show the old
            // model in the selector for the rest of the session, and send the old one on the next
            // set_model.
            case ClientMessages.SystemSubtype.ModelRefusalFallback:
                {
                    var fallback = obj.Val("fallback_model");
                    if (!string.IsNullOrEmpty(fallback) && fallback != Model)
                    {
                        _log.Warn($"[client] model_refusal_fallback: {Model} → {fallback}");
                        Model = fallback;
                    }
                    break;
                }

            // Every mutation of the CLI's permission mode is announced here: the ExitPlanMode
            // dialog approving a plan, Shift+Tab or /plan from a remote terminal, a rewind, our own
            // set_permission_mode: the CLI registers a single listener on the mode diff, so no path
            // escapes it. Approving a plan is the case that bites: the CLI leaves `plan` for
            // acceptEdits by itself, and the selector would keep reading "Plan" while files are
            // written. `break`, not `return`: the pane reads the same subtype for the compacting
            // spinner. A change of ours arrives here after the ack already wrote the field, so the
            // guard below keeps it silent.
            case ClientMessages.SystemSubtype.Status:
                {
                    var mode = obj.Val("permissionMode");
                    if (!string.IsNullOrEmpty(mode) && mode != PermissionMode)
                    {
                        _log.Debug(() => $"[client] permission mode {PermissionMode} → {mode}");
                        PermissionMode = mode;
                        PermissionModeChanged?.Invoke(this, mode);
                    }
                    break;
                }

            case ClientMessages.SystemSubtype.BridgeState:
                // Whole payload: the state values and the reconnect sequence are read from the
                // CLI's source, never observed on the wire, and the event may carry fields we
                // don't map yet.
                _log.Debug(() => $"[client] bridge_state {obj.ToIndentedString()}");
                BridgeStateChanged?.Invoke(this, new BridgeStateEventArgs
                {
                    State = obj.Val("state"),
                    Detail = obj.Val("detail"),
                    BridgeEpoch = (int?)obj["bridge_epoch"],
                });
                break;
        }
        SystemMessageReceived?.Invoke(this, obj);
    }

    private void HandleAssistant(JObject obj)
    {
        if (obj["message"] is not JObject m) { return; }
        AssistantMessageReceived?.Invoke(this, new AssistantMessageEventArgs
        {
            Model = m.Val("model", ""),
            StopReason = m.Val("stop_reason"),
            Content = m["content"],
            Usage = m["usage"] as JObject,
            Uuid = obj.Val("uuid"),
            // Wrapper-level like uuid, not inside `message`.
            Error = obj.Val("error"),
            Supersedes = (obj["supersedes"] as JArray)?
                .Select(t => t?.ToString())
                .Where(s => !string.IsNullOrEmpty(s))
                .ToArray(),
            Timestamp = obj.ValTimestampMs("timestamp"),
            ParentToolUseId = obj.Val("parent_tool_use_id"),
        });
    }

    private void HandleUser(JObject obj)
    {
        if (obj["message"] is not JObject m) { return; }
        UserMessageReceived?.Invoke(this, new UserMessageEventArgs
        {
            Content = m["content"],
            Uuid = obj.Val("uuid"),
            Timestamp = obj.ValTimestampMs("timestamp"),
            ToolUseResult = obj["tool_use_result"] as JObject,
            ParentToolUseId = obj.Val("parent_tool_use_id"),
            // The compaction summary ("This session is being continued…") rides as a role:user
            // line with plain-string content: skip it like a meta entry (shown lazily in the
            // compact banner, never as a user bubble). Since EmitUser now renders bare-string
            // content (slash commands), without this it would leak through as a user bubble.
            // On the live wire this is isSynthetic (the SDK folds isMeta || isVisibleInTranscriptOnly
            // into it: sdk.d.ts SDKUserMessage). The .jsonl-only isCompactSummary flag is handled
            // separately in SessionManager.History (it never rides the live stream).
            IsMeta = obj.Val("isMeta", false) || obj.Val("isSynthetic", false),
        });
    }

    private void HandleStreamEvent(JObject obj)
    {
        // Anthropic-style streaming envelope:
        // { type: "stream_event", event: { type: "content_block_delta", index, delta: { type:"text_delta", text:"..." } }, parent_tool_use_id }
        if (obj["event"] is not JObject ev) { return; }
        var evType = ev.Val("type", "");
        if (evType != "content_block_delta") { return; }
        if (ev["delta"] is not JObject delta) { return; }
        var deltaType = delta.Val("type", "");
        if (deltaType == "text_delta")
        {
            var text = delta.Val("text", "");
            if (string.IsNullOrEmpty(text)) { return; }
            AssistantTextDelta?.Invoke(this, new AssistantTextDeltaEventArgs
            {
                Delta = text,
                Index = ev.Val("index", 0),
                ParentToolUseId = obj.Val("parent_tool_use_id"),
            });
        }
        else if (deltaType == "thinking_delta")
        {
            // thinking text grows delta-by-delta; estimated_tokens rides some frames only (-1 = absent).
            AssistantThinkingDelta?.Invoke(this, new AssistantThinkingDeltaEventArgs
            {
                Delta = delta.Val("thinking", ""),
                Index = ev.Val("index", 0),
                EstimatedTokens = delta["estimated_tokens"] != null ? delta.Val("estimated_tokens", -1) : -1,
                ParentToolUseId = obj.Val("parent_tool_use_id"),
            });
        }
        // signature_delta and other delta types are intentionally ignored (not needed by the UI).
    }

    private void HandleToolProgress(JObject obj)
        => ToolProgressReceived?.Invoke(this, new ToolProgressEventArgs
        {
            ToolUseId = obj.Val("tool_use_id", ""),
            ToolName = obj.Val("tool_name", ""),
            ElapsedSeconds = obj.Val("elapsed_time_seconds", 0),
            ParentToolUseId = obj.Val("parent_tool_use_id"),
            TaskId = obj.Val("task_id"),
        });

    private void HandleResult(JObject obj)
    {
        var subtype = obj.Val("subtype", "");
        ResultReceived?.Invoke(this, new ResultEventArgs
        {
            Subtype = subtype,
            DurationMs = obj.Val("duration_ms", 0),
            DurationApiMs = obj.Val("duration_api_ms", 0),
            IsError = obj.Val("is_error", false),
            NumTurns = obj.Val("num_turns", 0),
            TotalCostUsd = obj["total_cost_usd"]?.Type == JTokenType.Float || obj["total_cost_usd"]?.Type == JTokenType.Integer
                ? (double?)obj.Val<double>("total_cost_usd", 0) : null,
            StopReason = obj.Val("stop_reason"),
            Usage = obj["usage"] as JObject,
            ModelUsage = obj["modelUsage"] as JObject,
            ErrorText = ResultErrorText(obj, subtype),
            TerminalReason = obj.Val("terminal_reason", ""),
        });
    }

    /// <summary>The failure text of a `result`: the error subtypes carry `errors[]`, while a
    /// success-subtype result that is still flagged is_error puts it in `result`. Empty when
    /// the turn didn't fail.</summary>
    private static string ResultErrorText(JObject obj, string subtype)
    {
        if (!obj.Val("is_error", false)) { return ""; }
        if (subtype == "success") { return obj.Val("result", "") ?? ""; }
        var errors = (obj["errors"] as JArray)?
            .Select(e => e?.ToString()?.Trim())
            .Where(e => !string.IsNullOrEmpty(e));
        return errors != null ? string.Join("; ", errors) : "";
    }

    private void HandleRateLimit(JObject obj)
        => RateLimitReceived?.Invoke(this, new RateLimitEventArgs { Info = ParseRateLimitInfo(obj["rate_limit_info"] as JObject) });

    /// <summary>Fail every in-flight control_request and forget tracked tool
    /// requests. Called when the process exits (so awaiters don't hang to their
    /// timeout) and on Dispose.</summary>
    private void RejectPendingRequests(string reason)
    {
        foreach (var kv in _pending) { kv.Value.TrySetException(new InvalidOperationException(reason)); }
        _pending.Clear();
        _toolRequestIds.Clear();
    }
}
