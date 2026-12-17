# SPDX-FileCopyrightText: Copyright Corsinvest Srl
# SPDX-License-Identifier: GPL-3.0-only
r"""Generate a fake session .jsonl for the documentation screenshots.

Local dev helper: the session is written straight into the CLI's own store so the extension lists
it like any other. English throughout, so the screenshots match the docs.

Usage:  python docs/scripts/screenshots/make-demo-session.py [working-directory]
The working directory decides which project folder the session lands in: it must be the folder of
the solution the pane is opened on. Default: C:\Temp\RetryDemo, the copy of demo/ that setup.ps1 makes.
"""
import datetime, io, json, os, re, sys, uuid

CWD = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else r"C:\Temp\RetryDemo"
SESSION = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"
# The CLI's own folder name: the path with every non-alphanumeric character replaced by '-'.
FOLDER = os.path.join(os.environ["USERPROFILE"], ".claude", "projects", re.sub(r"[^A-Za-z0-9]", "-", CWD))
MODEL = "claude-opus-5-5"
BRANCH = "main"
VER = "2.1.289"

_t = [0]
DAY = "2026-10-05"
def ts():
    _t[0] += 3
    return f"{DAY}T10:{_t[0] // 60:02d}:{_t[0] % 60:02d}.000Z"

lines, prev = [], None

def add(rec):
    global prev
    rec["uuid"] = str(uuid.uuid4())
    rec["parentUuid"] = prev
    rec.update(isSidechain=False, userType="external", entrypoint="claude-vscode",
               cwd=CWD, sessionId=SESSION, timestamp=ts(), version=VER, gitBranch=BRANCH)
    prev = rec["uuid"]
    lines.append(rec)

def user(text):
    add({"type": "user", "permissionMode": "default", "origin": {"kind": "human"},
         "promptSource": "sdk", "promptId": str(uuid.uuid4()),
         "message": {"role": "user", "content": [{"type": "text", "text": text}]}})

def assistant(blocks):
    add({"type": "assistant", "effort": "high", "requestId": "req_" + uuid.uuid4().hex[:20],
         "message": {"model": MODEL, "id": "msg_" + uuid.uuid4().hex[:20], "type": "message",
                     "role": "assistant", "content": blocks, "stop_reason": None,
                     "usage": {"input_tokens": 4, "output_tokens": 180,
                               "cache_read_input_tokens": 41200}}})

def result(tid, content, is_error=False, tool_use_result=None):
    rec = {"type": "user", "message": {"role": "user", "content": [
        {"type": "tool_result", "content": content, "is_error": is_error, "tool_use_id": tid}]}}
    if tool_use_result is not None:
        rec["toolUseResult"] = tool_use_result
    add(rec)

def tool(name, inp):
    return {"type": "tool_use", "id": "toolu_" + uuid.uuid4().hex[:22], "name": name, "input": inp}

def edit(path, old, new, start, before=(), after=()):
    """An Edit plus the patch the CLI would have computed, which is what gives the inline diff the
    file's own line numbers. `start` is the 1-based line of the first context line."""
    t = tool("Edit", {"replace_all": False, "file_path": path, "old_string": old, "new_string": new})
    assistant([t])
    o, n = old.split("\n"), new.split("\n")
    hunk = {"oldStart": start, "oldLines": len(before) + len(o) + len(after),
            "newStart": start, "newLines": len(before) + len(n) + len(after),
            "lines": [" " + l for l in before] + ["-" + l for l in o] + ["+" + l for l in n]
                     + [" " + l for l in after]}
    result(t["id"], "The file has been updated successfully.", tool_use_result={
        "filePath": path, "oldString": old, "newString": new, "originalFile": None,
        "structuredPatch": [hunk], "userModified": False, "replaceAll": False})

def todos(*items):
    """items: (status, text). status is pending / in_progress / completed."""
    t = tool("TodoWrite", {"todos": [
        {"content": text, "status": status, "activeForm": text} for status, text in items]})
    assistant([t])
    result(t["id"], "Todos have been modified successfully.")

def write(path, content):
    """A Write that creates a file: the row shows the content and its line count."""
    t = tool("Write", {"file_path": path, "content": content})
    assistant([t])
    result(t["id"], "File created successfully at: " + path, tool_use_result={
        "type": "create", "filePath": path, "content": content, "structuredPatch": [],
        "originalFile": None})

# Sub-agents' own transcripts, written beside the session by save(): (agentId, meta, lines).
subagents = []

def agent(description, prompt, report, seconds, tokens, tools, kind="Explore", steps=()):
    """A finished sub-agent: the totals are what the Agent row shows once it is done. `steps`,
    (tool name, input, output) each, become its own transcript, which the Agents panel's details
    read; without them the details are empty."""
    t = tool("Agent", {"description": description, "prompt": prompt, "subagent_type": kind})
    assistant([t])
    agent_id = uuid.uuid4().hex[:16]
    result(t["id"], [{"type": "text", "text": report}], tool_use_result={
        "status": "completed", "prompt": prompt, "agentId": agent_id,
        "content": [{"type": "text", "text": report}],
        "totalDurationMs": seconds * 1000, "totalTokens": tokens, "totalToolUseCount": tools})
    if not steps:
        return
    sub, last = [], [None]
    def put(rec):
        rec.update(uuid=str(uuid.uuid4()), parentUuid=last[0], isSidechain=True, agentId=agent_id,
                   userType="external", cwd=CWD, sessionId=SESSION, timestamp=ts(), version=VER)
        last[0] = rec["uuid"]
        sub.append(rec)
    def said(blocks, total):
        put({"type": "assistant", "message": {"model": MODEL, "id": "msg_" + uuid.uuid4().hex[:20],
             "type": "message", "role": "assistant", "content": blocks, "stop_reason": None,
             "usage": {"input_tokens": 2, "output_tokens": 120, "cache_read_input_tokens": total - 122}}})
    put({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": prompt}]}})
    for name, inp, out in steps:
        st = tool(name, inp)
        said([st], tokens)
        put({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "content": out, "is_error": False, "tool_use_id": st["id"]}]}})
    said([{"type": "text", "text": report}], tokens)
    subagents.append((agent_id, {"agentType": kind, "description": description,
                                 "toolUseId": t["id"], "spawnDepth": 1, "finished": True}, sub))

RETRY = CWD + r"\src\Net\RetryPolicy.cs"
TESTS = CWD + r"\tests\Net.Tests\RetryPolicyTests.cs"
NEWTEST = CWD + r"\tests\Net.Tests\RetryAfterTests.cs"
POLLER = CWD + r"\src\Sync\FeedPoller.cs"
UPLOADER = CWD + r"\src\Telemetry\Uploader.cs"

# The conversation.
user("The retry helper gives up too early on 429s. Can you make it back off properly?")

assistant([{"type": "text", "text": "Let me look at the current implementation first."}])

t = tool("Read", {"file_path": RETRY})
assistant([t])
result(t["id"],
    "     1\tnamespace Net;\n"
    "     2\t\n"
    "     3\tpublic static class RetryPolicy\n"
    "     4\t{\n"
    "     5\t    public static async Task<HttpResponseMessage> SendWithRetryAsync(\n"
    "     6\t        HttpClient client, HttpRequestMessage request, int maxAttempts = 3)\n"
    "     7\t    {\n"
    "     8\t        for (var attempt = 1; ; attempt++)\n"
    "     9\t        {\n"
    "    10\t            var response = await client.SendAsync(request);\n"
    "    11\t            if (response.IsSuccessStatusCode || attempt == maxAttempts) { return response; }\n"
    "    12\t            await Task.Delay(500);\n"
    "    13\t        }\n"
    "    14\t    }\n"
    "    15\t}")

assistant([{"type": "text", "text":
    "Three problems: a flat 500 ms delay regardless of attempt, no jitter (so parallel callers "
    "retry in lockstep), and `Retry-After` is ignored even though the server tells us exactly how "
    "long to wait. Fixing all three."}])

todos(("in_progress", "Back off exponentially, with jitter"),
      ("pending", "Honour Retry-After"),
      ("pending", "Cover Retry-After with a test"),
      ("pending", "Run the retry policy tests"))

edit(RETRY,
     "            await Task.Delay(500);",
     "\n"
     "            // Honour Retry-After when the server sends it: it knows better than our curve.\n"
     "            var delay = response.Headers.RetryAfter?.Delta\n"
     "                        ?? TimeSpan.FromMilliseconds(250 * Math.Pow(2, attempt - 1));\n"
     "            // Full jitter, so parallel callers do not retry in lockstep and hammer the server.\n"
     "            await Task.Delay(delay * Random.Shared.NextDouble());",
     start=9,
     before=("        {",
             "            var response = await client.SendAsync(request);",
             "            if (response.IsSuccessStatusCode || attempt == maxAttempts) { return response; }"),
     after=("        }", "    }"))

t = tool("Bash", {"command": "dotnet test tests/Net.Tests --filter RetryPolicy",
                  "description": "Run the retry policy tests"})
assistant([t])
result(t["id"],
    "Determining projects to restore...\n"
    "  Net.Tests -> tests/Net.Tests/bin/Debug/net8.0/Net.Tests.dll\n"
    "\n"
    "  Failed RetryPolicyTests.Waits_between_attempts [38 ms]\n"
    "  Error Message:\n"
    "   Assert.Equal() Failure: Values differ\n"
    "   Expected: 00:00:00.5000000\n"
    "   Actual:   00:00:00.1832000\n"
    "  Stack Trace:\n"
    "     at RetryPolicyTests.Waits_between_attempts() in tests/Net.Tests/RetryPolicyTests.cs:line 42\n"
    "\n"
    "Failed!  - Failed: 1, Passed: 6, Skipped: 0, Duration: 431 ms", is_error=True)

assistant([{"type": "text", "text":
    "One test fails, and it is right to: `RetryPolicyTests.cs:42` asserted the old flat 500 ms. "
    "With jitter the delay is a range, not a value, so the test should check the upper bound."}])

edit(TESTS,
     "        Assert.Equal(TimeSpan.FromMilliseconds(500), clock.Waited[0]);",
     "        // Full jitter: anything from zero up to the first step of the curve.\n"
     "        Assert.InRange(clock.Waited[0], TimeSpan.Zero, TimeSpan.FromMilliseconds(250));",
     start=40,
     before=("        await RetryPolicy.SendWithRetryAsync(client, Request(), clock: clock);",
             ""),
     after=("    }",))

write(NEWTEST,
      "public class RetryAfterTests\n"
      "{\n"
      "    [Fact]\n"
      "    public async Task Retry_After_wins_over_the_curve()\n"
      "    {\n"
      "        var clock = new FakeClock();\n"
      "        var client = Clients.Answering(TooManyRequests(retryAfter: TimeSpan.FromSeconds(4)), Ok());\n"
      "\n"
      "        await RetryPolicy.SendWithRetryAsync(client, Request(), clock: clock);\n"
      "\n"
      "        // Jitter still applies, so the bound is the server's figure, not our 250 ms.\n"
      "        Assert.InRange(clock.Waited[0], TimeSpan.Zero, TimeSpan.FromSeconds(4));\n"
      "    }\n"
      "}\n")

t = tool("Bash", {"command": "dotnet test tests/Net.Tests --filter \"RetryPolicy|RetryAfter\"",
                  "description": "Run the retry tests again"})
assistant([t])
result(t["id"],
    "Determining projects to restore...\n"
    "  Net.Tests -> tests/Net.Tests/bin/Debug/net8.0/Net.Tests.dll\n"
    "\n"
    "Passed!  - Failed: 0, Passed: 8, Skipped: 0, Duration: 447 ms")

todos(("completed", "Back off exponentially, with jitter"),
      ("completed", "Honour Retry-After"),
      ("completed", "Cover Retry-After with a test"),
      ("completed", "Run the retry policy tests"))

assistant([{"type": "text", "text":
    "Done: 8 tests green.\n\n"
    "The delay now doubles per attempt (250 ms, 500 ms, 1 s...) and `Retry-After` wins when the "
    "server sends it. Full jitter means two callers hitting the same 429 no longer retry at the "
    "same instant. The change is in `RetryPolicy.cs:12-17`.\n\n"
    "One thing worth deciding: `maxAttempts` is still 3, so the worst case is about 1.75 s of "
    "waiting. If this path is user-facing that is fine; for a background job you would probably "
    "want more."}])

user("Good catch. Is anything else calling SendAsync directly and skipping the retry?")

agent("Find direct SendAsync callers",
      "List every call to HttpClient.SendAsync under src/ that does not go through "
      "RetryPolicy.SendWithRetryAsync. For each one say what the call is for and whether a retry "
      "would be appropriate.",
      "Two callers bypass the retry policy.\n\n"
      "- src/Sync/FeedPoller.cs:16: polls a third-party feed on a timer. Rate limits are expected "
      "here; it should retry.\n"
      "- src/Telemetry/Uploader.cs:16: fire-and-forget telemetry upload. A retry would add load "
      "for data nobody waits on.\n\n"
      "src/Net/RetryPolicy.cs:10 is the policy's own call and is not a bypass.",
      seconds=42, tokens=18400, tools=3,
      steps=[("Grep", {"pattern": "SendAsync\\(", "path": "src", "output_mode": "content", "-n": True},
              "src\\Net\\RetryPolicy.cs:10:        var response = await _client.SendAsync(request, ct);\n"
              "src\\Sync\\FeedPoller.cs:16:        var res = await _http.SendAsync(req, ct);\n"
              "src\\Telemetry\\Uploader.cs:16:        _ = _http.SendAsync(req);"),
             ("Read", {"file_path": POLLER},
              "14\t        var req = new HttpRequestMessage(HttpMethod.Get, _feedUrl);\n"
              "15\t        req.Headers.IfNoneMatch.Add(_etag);\n"
              "16\t        var res = await _http.SendAsync(req, ct);"),
             ("Read", {"file_path": UPLOADER},
              "15\t        var req = new HttpRequestMessage(HttpMethod.Post, _collector) { Content = body };\n"
              "16\t        _ = _http.SendAsync(req);")])

assistant([{"type": "text", "text":
    "Two of them bypass it.\n\n"
    "| Caller | Where | Should it retry? |\n"
    "|---|---|---|\n"
    "| `FeedPoller` | `FeedPoller.cs:16` | Yes: it polls a third-party feed on a timer, which is "
    "where 429s come from |\n"
    "| `Uploader` | `Uploader.cs:16` | No: fire-and-forget telemetry, retrying adds load for data "
    "nobody is waiting on |\n\n"
    "Shall I do the poller and leave telemetry as it is?"}])

user("Yes, just the poller. And add a note so the next person does not 'fix' the telemetry one.")

edit(POLLER,
     "            using var res = await _http.SendAsync(req, ct);",
     "            using var res = await RetryPolicy.SendWithRetryAsync(_http, req);",
     start=14,
     before=("            var req = new HttpRequestMessage(HttpMethod.Get, _feedUrl);",
             "            req.Headers.IfNoneMatch.Add(_etag);"),
     after=("            if (res.StatusCode == HttpStatusCode.NotModified) { return; }",))

edit(UPLOADER,
     "        var res = await _client.SendAsync(msg);",
     "        // Deliberately NOT SendWithRetryAsync: this is fire-and-forget telemetry. If the\n"
     "        // endpoint is rate-limiting us, retrying adds load for data nobody is waiting on.\n"
     "        var res = await _client.SendAsync(msg);",
     start=14,
     before=("        var msg = new HttpRequestMessage(HttpMethod.Post, _endpoint)",
             "        { Content = JsonContent.Create(batch) };"),
     after=("        _lastStatus = res.StatusCode;",))

t = tool("mcp__vs__build_solution", {})
assistant([t])
result(t["id"], [{"type": "text", "text": json.dumps(
    {"ok": True, "failedProjects": 0, "message": "Build succeeded: 4 projects, 0 errors",
     "configuration": "Debug|Any CPU", "errors": []}, indent=2)}])

assistant([{"type": "text", "text":
    "Both done, build clean.\n\n"
    "The poller now backs off like everything else, and the telemetry call carries a comment "
    "explaining why it does not, so the next person reads the reasoning instead of assuming it "
    "was an oversight."}])

def save(title):
    os.makedirs(FOLDER, exist_ok=True)
    path = os.path.join(FOLDER, SESSION + ".jsonl")
    # Compact, like the CLI writes it: the extension's statistics index matches "type":"assistant"
    # literally and skips a line spaced any other way.
    compact = dict(ensure_ascii=False, separators=(",", ":"))
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        for r in lines:
            f.write(json.dumps(r, **compact) + "\n")
        f.write(json.dumps({"type": "custom-title", "sessionId": SESSION, "customTitle": title,
                            "timestamp": ts()}, **compact) + "\n")
    for agent_id, meta, sub in subagents:
        folder = os.path.join(FOLDER, SESSION, "subagents")
        os.makedirs(folder, exist_ok=True)
        with io.open(os.path.join(folder, f"agent-{agent_id}.jsonl"), "w", encoding="utf-8", newline="\n") as f:
            for r in sub:
                f.write(json.dumps(r, **compact) + "\n")
        with io.open(os.path.join(folder, f"agent-{agent_id}.meta.json"), "w", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(meta, **compact))
    subagents.clear()
    # The file's time is the session's, or a list sorted by it would put the last one written first.
    when = datetime.datetime.fromisoformat(DAY + "T10:30:00+00:00").timestamp()
    os.utime(path, (when, when))
    print("written:", path, len(lines) + 1, "lines")

save("Fix retry back-off on 429")

# A few short sessions besides, so Session History has a list to show. Older days: the main one
# stays the most recent.
for sid, day, title, ask, answer in [
    ("1b2c3d4e-5f60-4789-abcd-ef0123456780", "2026-10-04", "Explain FeedPoller", "What does FeedPoller do?",
     "It polls the feed endpoint every 30 seconds and hands each new item to the sync queue. It sends "
     "through `HttpClient.SendAsync` directly, so it does not go through `RetryPolicy`."),
    ("2c3d4e5f-6071-4890-abcd-ef0123456781", "2026-10-02", "Add jitter tests", "Add tests for the jitter in RetryPolicy.",
     "Added two tests to `RetryPolicyTests`: the delay stays within the back-off window, and two "
     "callers do not wait the same time. Both pass."),
    ("3d4e5f60-7182-4901-abcd-ef0123456782", "2026-09-29", "Telemetry upload timeout", "Why does the telemetry upload time out?",
     "The uploader uses the default `HttpClient` timeout of 100 seconds and the collector answers "
     "slowly under load. A shorter timeout and a single retry are enough here."),
]:
    SESSION, DAY, lines, prev, _t[0] = sid, day, [], None, 0
    user(ask)
    assistant([{"type": "text", "text": answer}])
    save(title)
