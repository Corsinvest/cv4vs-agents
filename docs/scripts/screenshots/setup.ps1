# SPDX-FileCopyrightText: Copyright Corsinvest Srl
# SPDX-License-Identifier: GPL-3.0-only

<#
.SYNOPSIS
Prepares the Visual Studio experimental instance that capture.mjs takes the documentation
screenshots from.

.DESCRIPTION
Copies demo/ to C:\Temp\RetryDemo, writes the English demo session into the CLI's store for that
folder, and starts devenv /rootsuffix Exp on the demo solution with the WebView2 remote-debugging
port open, so capture.mjs can reach the chat pane over CDP. The extension must already be installed
in the Exp hive (F5 once, or tools\extension.ps1).

-Monitor picks the screen the window opens on (0-based, in Screen.AllScreens order), so the
instance can run on a second screen while you keep working on the first.

-Cleanup removes the demo folder, its WebView2 profile and its sessions from the CLI's store.
#>
param(
    [string]$Target = 'C:\Temp\RetryDemo',
    [int]$Port = 9222,
    [int]$Monitor = -1,
    [switch]$NoLaunch,
    [switch]$Cleanup
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
# The CLI's project folder name: the path with every non-alphanumeric character replaced by '-'.
$store = Join-Path $env:USERPROFILE ('.claude\projects\' + ($Target -replace '[^A-Za-z0-9]', '-'))

if ($Cleanup) {
    Remove-Item -Recurse -Force $Target, "$Target-webview2", $store -ErrorAction SilentlyContinue
    Write-Host "Removed $Target and its sessions."
    return
}

Remove-Item -Recurse -Force $Target -ErrorAction SilentlyContinue
# The demo folder's sessions are all ours: start from the demo one alone, so Session History shows
# nothing a previous run left behind.
Remove-Item -Recurse -Force $store -ErrorAction SilentlyContinue
Copy-Item -Recurse (Join-Path $here 'demo') $Target
python (Join-Path $here 'make-demo-session.py') $Target
if ($LASTEXITCODE -ne 0) { throw 'make-demo-session.py failed' }

if ($NoLaunch) { return }

$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -prerelease -property productPath
# Read by every WebView2 the process starts; VS's own WebViews get the port too, capture.mjs picks
# the chat page by its URL. The loader's overrides win over what the extension passes in code.
# A user data folder of its own: WebView2 runs one browser per folder, and a Visual Studio already
# open with the extension holds the usual one with other arguments, so the chat would never load.
# English numbers and dates whatever the machine's locale: the pages are in English.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --lang=en-US"
$env:WEBVIEW2_USER_DATA_FOLDER = "$Target-webview2"
$proc = Start-Process $vs -ArgumentList '/rootsuffix', 'Exp', "`"$Target\RetryDemo.slnx`"" -PassThru
Remove-Item Env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, Env:WEBVIEW2_USER_DATA_FOLDER

if ($Monitor -lt 0) { return }

# The splash comes first, and Visual Studio moves its window back to where it last was once loaded:
# vs.ps1 waits for the main window and keeps it on the screen asked for.
Start-Sleep -Seconds 5
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'vs.ps1') -ProcessId $proc.Id -Monitor $Monitor
Write-Host "devenv $($proc.Id), CDP on port $Port"
