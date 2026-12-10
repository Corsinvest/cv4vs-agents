# SPDX-FileCopyrightText: Copyright Corsinvest Srl
# SPDX-License-Identifier: GPL-3.0-only

<#
.SYNOPSIS
Drives the experimental Visual Studio instance for capture.mjs: runs a command through its DTE,
lists commands, and captures a window to a PNG.

.EXAMPLE
vs.ps1 -List cv4vs
vs.ps1 -Command 'View.Statistics'
vs.ps1 -Raise 0x100                          # a command of the extension by id (the profile seed: a new pane)
vs.ps1 -PickSession 'Fix retry'            # in the open Session History popup: filter, then Enter
vs.ps1 -ClosePopups                        # close every WPF popup the Exp has left open
vs.ps1 -Monitor 0                          # the Exp and its floating windows on that screen, checked
vs.ps1 -ListWindows                        # every window of the Exp, with the screen it is on
vs.ps1 -Close 'Opzioni'                     # WM_CLOSE to the Exp's top-level windows with that title
vs.ps1 -Shot out.png                       # the main window
vs.ps1 -Shot out.png -Title 'Options'       # the first top-level window of devenv with that title
vs.ps1 -Pane Statistics -PaneWidth 1400     # float that tool window or document, sized and centred
vs.ps1 -Shot out.png -Pane Statistics       # the floating frame holding that window
vs.ps1 -ClosePane Statistics                # close that tool window or document through DTE
vs.ps1 -FindPane 'Claude Code*'             # fails unless a window with that caption is open
vs.ps1 -Open C:\Temp\RetryDemo\src\Net\RetryPolicy.cs -Lines 10-12  # open a file, select lines
vs.ps1 -Menu 'Visualizza/cv4vs Agents'      # open a main-menu path through UI Automation
vs.ps1 -Invoke BtnMore                      # press a control of the Exp by AutomationId, or a menu item by name
vs.ps1 -Combo 'RangeCombo=All time'         # pick an item of a combo box, by AutomationId and text
vs.ps1 -TreePath 'All/Claude*/C:/Temp/RetryDemo/Fix retry*'   # expand a tree down a path of labels, select the last
vs.ps1 -ShotMenu out.png                    # the innermost open menu, from the screen
vs.ps1 -Invoke BtnMore -ShotMenu out.png -Shadow 0,0,0   # a context menu: no shadow to trim
vs.ps1 -ShotPopup out.png                   # the open WPF popup (Session History), from the screen
#>
param(
    [string]$Command,
    [string]$Raise,
    [string]$Arguments = '',
    [string]$List,
    [string]$PickSession,
    [switch]$ClosePopups,
    [int]$Monitor = -1,
    [switch]$ListWindows,
    [string]$Close,
    [string]$Pane = 'Chat *',
    [string]$ClosePane,
    [string]$FindPane,
    [string]$Open,
    [string]$Lines,
    [string]$Invoke,
    [string]$Combo,
    [string]$TreePath,
    [string]$Menu,
    [string]$ShotMenu,
    [string]$ShotPopup,
    [int]$Margin = 0,
    [string]$Shadow = '12,1.6,12.8',
    [int]$PaneWidth,
    [int]$PaneHeight = 1000,
    [string]$Shot,
    [string]$Title,
    [switch]$FromScreen,
    [int]$ProcessId = 0
)

$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Drawing @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class VsDriver
{
    [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int r, out IRunningObjectTable t);
    [DllImport("ole32.dll")] static extern int CreateBindCtx(int r, out IBindCtx c);

    // The DTE of one devenv process: the ROT names it "!VisualStudio.DTE.<ver>:<pid>".
    public static object Dte(int pid)
    {
        IRunningObjectTable rot; GetRunningObjectTable(0, out rot);
        IEnumMoniker e; rot.EnumRunning(out e);
        var m = new IMoniker[1];
        while (e.Next(1, m, IntPtr.Zero) == 0)
        {
            IBindCtx ctx; CreateBindCtx(0, out ctx);
            string name; m[0].GetDisplayName(ctx, null, out name);
            if (name.StartsWith("!VisualStudio.DTE.") && name.EndsWith(":" + pid))
            {
                object o; rot.GetObject(m[0], out o); return o;
            }
        }
        return null;
    }

    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

    public static List<string> Windows(int pid)
    {
        var list = new List<string>();
        EnumWindows((h, l) =>
        {
            uint p; GetWindowThreadProcessId(h, out p);
            if (p == pid && IsWindowVisible(h))
            {
                var sb = new StringBuilder(256); GetWindowText(h, sb, 256);
                list.Add(h.ToInt64() + "\t" + sb);
            }
            return true;
        }, IntPtr.Zero);
        return list;
    }

    // PrintWindow with PW_RENDERFULLCONTENT: works for a window behind others or on another screen,
    // and for WPF/DirectComposition content that a BitBlt of the screen would miss.
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    public static void DpiAware() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }

    // From the screen instead: right for a window in front, and for WPF hosted in a Win32 dialog
    // (the Options pages), which PrintWindow draws with a band missing.
    public static void CaptureScreen(IntPtr h, string path)
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        SetForegroundWindow(h);
        System.Threading.Thread.Sleep(400);
        RECT r; DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT)));
        using (var bmp = new Bitmap(r.R - r.L, r.B - r.T))
        {
            using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(r.L, r.T, 0, 0, bmp.Size);
            bmp.Save(path, ImageFormat.Png);
        }
    }

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);

    // A region of the screen, without bringing anything to the front: an open menu closes as soon
    // as another window takes the focus.
    public static void CaptureRegion(int l, int t, int r, int b, string path)
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        using (var bmp = new Bitmap(r - l, b - t))
        {
            using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(l, t, 0, 0, bmp.Size);
            bmp.Save(path, ImageFormat.Png);
        }
    }

    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    public static double ScaleOf(IntPtr h) { return GetDpiForWindow(h) / 96.0; }

    public static RECT FrameOf(IntPtr h) { RECT r; DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))); return r; }

    public static void Capture(IntPtr h, string path)
    {
        // Per-monitor aware, or the rectangles come back scaled for a screen that is not 100%.
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        RECT r; DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT)));
        RECT w; GetWindowRectRaw(h, out w);
        using (var full = new Bitmap(w.R - w.L, w.B - w.T))
        {
            using (var g = Graphics.FromImage(full))
            {
                var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc);
            }
            // Drop the invisible resize border: keep only the frame DWM draws.
            var crop = new Rectangle(r.L - w.L, r.T - w.T, r.R - r.L, r.B - r.T);
            using (var cut = full.Clone(crop, full.PixelFormat)) cut.Save(path, ImageFormat.Png);
        }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    public static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }

    public static RECT RectOf(IntPtr h) { RECT r; GetWindowRectRaw(h, out r); return r; }

    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool repaint);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);

    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);

    // A key sent to one window of the Exp only. SendKeys would type into whatever window is in
    // front, which is the user's while they keep working on the other screen.
    public static void PostKey(IntPtr h, int vk)
    {
        PostMessage(h, 0x100, new IntPtr(vk), new IntPtr(0x00000001));
        PostMessage(h, 0x101, new IntPtr(vk), new IntPtr(unchecked((int)0xC0000001)));
    }

    [DllImport("user32.dll", EntryPoint = "GetWindowRect")] static extern bool GetWindowRectRaw(IntPtr h, out RECT r);
}
'@

if ($ProcessId -eq 0) {
    $ProcessId = (Get-CimInstance Win32_Process -Filter "name='devenv.exe'" |
        Where-Object { $_.CommandLine -match '/rootsuffix\s+Exp' } | Select-Object -First 1).ProcessId
    if (-not $ProcessId) { throw 'No experimental devenv is running: start it with setup.ps1.' }
}

if ($List) {
    $dte = [VsDriver]::Dte($ProcessId)
    foreach ($c in $dte.Commands) { if ($c.Name -and $c.Name -match $List) { $c.Name } }
}

if ($Command) {
    $dte = [VsDriver]::Dte($ProcessId)
    $dte.ExecuteCommand($Command, $Arguments)
}

if ($Raise) {
    # A dynamic menu entry (the profiles) has no command name: raise it by GUID and id.
    $dte = [VsDriver]::Dte($ProcessId)
    $in = $null; $out = $null
    $dte.Commands.Raise('{a2b3c4d5-e6f7-8901-cdef-ab1234567890}', [Convert]::ToInt32($Raise, 16), [ref]$in, [ref]$out)
}

if ($PickSession) {
    Add-Type -AssemblyName UIAutomationClient
    $AE = [Windows.Automation.AutomationElement]
    $cond = New-Object Windows.Automation.AndCondition(
        (New-Object Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $ProcessId)),
        (New-Object Windows.Automation.PropertyCondition($AE::ClassNameProperty, 'Popup')))
    $popup = $null
    for ($i = 0; $i -lt 20 -and -not $popup; $i++) { $popup = $AE::RootElement.FindFirst('Children', $cond); if (-not $popup) { Start-Sleep -Milliseconds 250 } }
    if (-not $popup) { throw 'The Session History popup is not open.' }
    $search = $popup.FindFirst('Descendants', (New-Object Windows.Automation.PropertyCondition($AE::AutomationIdProperty, 'SearchBox')))
    $search.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($PickSession)
    Start-Sleep -Milliseconds 400
    # The search box has the focus when the popup opens; Enter there resumes the first match.
    [VsDriver]::PostKey([IntPtr]$popup.Current.NativeWindowHandle, 0x0D)
}

if ($Monitor -ge 0) {
    # Visual Studio puts its window back where it last was once it has finished loading, after a
    # first move: so move, then check for a while that it stays, and move it again if not.
    [VsDriver]::DpiAware()
    Add-Type -AssemblyName System.Windows.Forms
    $screen = [System.Windows.Forms.Screen]::AllScreens[$Monitor]
    $proc = Get-Process -Id $ProcessId
    $stable = 0
    for ($i = 0; $i -lt 60 -and $stable -lt 6; $i++) {
        $proc.Refresh()
        $h = $proc.MainWindowHandle
        if ($h -ne [IntPtr]::Zero -and $proc.MainWindowTitle -like '*Visual Studio*') {
            if ([System.Windows.Forms.Screen]::FromHandle($h).DeviceName -eq $screen.DeviceName) { $stable++ }
            else {
                $stable = 0
                $a = $screen.WorkingArea
                [VsDriver]::ShowWindow($h, 1) | Out-Null
                [VsDriver]::MoveWindow($h, $a.X, $a.Y, $a.Width, $a.Height, $true) | Out-Null
                [VsDriver]::ShowWindow($h, 3) | Out-Null
            }
        }
        Start-Sleep -Milliseconds 500
    }
    if ($stable -lt 6) { throw "The Exp window would not stay on monitor $Monitor ($($screen.DeviceName))." }
    "Exp on monitor $Monitor ($($screen.DeviceName))"

    # Floating tool windows (the chat pane, restored with the solution's layout) are top-level
    # windows of their own, and come back where they were too: centre each on the same screen.
    $a = $screen.WorkingArea
    foreach ($w in [VsDriver]::Windows($ProcessId)) {
        $h = [IntPtr][long](($w -split "`t", 2)[0]); $title = ($w -split "`t", 2)[1]
        if ($h -eq $proc.MainWindowHandle -or $title -eq '') { continue }
        if ([System.Windows.Forms.Screen]::FromHandle($h).DeviceName -eq $screen.DeviceName) { continue }
        $r = [VsDriver]::RectOf($h)
        $width = [Math]::Min($r.R - $r.L, $a.Width); $height = [Math]::Min($r.B - $r.T, $a.Height)
        [VsDriver]::MoveWindow($h, $a.X + [int](($a.Width - $width) / 2), $a.Y + [int](($a.Height - $height) / 2), $width, $height, $true) | Out-Null
        Start-Sleep -Milliseconds 300
        $on = [System.Windows.Forms.Screen]::FromHandle($h).DeviceName
        if ($on -ne $screen.DeviceName) { throw "'$title' stays on $on." }
        "'$title' moved to $on"
    }
}

if ($Close) {
    foreach ($w in [VsDriver]::Windows($ProcessId)) {
        if (($w -split "`t", 2)[1] -eq $Close) {
            [VsDriver]::PostMessage([IntPtr][long](($w -split "`t", 2)[0]), 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
        }
    }
}

if ($ListWindows) {
    [VsDriver]::DpiAware()
    Add-Type -AssemblyName System.Windows.Forms
    foreach ($w in [VsDriver]::Windows($ProcessId)) {
        $h = [IntPtr][long](($w -split "`t", 2)[0])
        "$(($w -split "`t", 2)[1]) | $([VsDriver]::ClassOf($h)) | $([System.Windows.Forms.Screen]::FromHandle($h).DeviceName)"
    }
}

# Process.MainWindowHandle follows the last active window, which can be a floating frame: the
# main window is the one titled after Visual Studio.
function Get-MainHandle {
    $w = [VsDriver]::Windows($ProcessId) | Where-Object { ($_ -split "`t", 2)[1] -like '*Microsoft Visual Studio*' } | Select-Object -First 1
    if ($w) { [IntPtr][long](($w -split "`t", 2)[0]) } else { (Get-Process -Id $ProcessId).MainWindowHandle }
}

# Explicit IDispatch calls: PowerShell's own COM adapter reads every property of this DTE, reached
# through the ROT, as empty. Retried: VS rejects a call while it is busy (RPC_E_CALL_REJECTED),
# which it is right after a window changes state. The comma keeps PowerShell from unrolling a
# returned collection into its items.
$B = [Reflection.BindingFlags]
function Invoke-Com($target, $name, $flags, $argList) {
    for ($i = 0; ; $i++) {
        try { return ,[System.__ComObject].InvokeMember($name, $flags, $null, $target, $argList) }
        catch { if ($i -ge 40 -or $_.Exception.InnerException.HResult -ne -2147418111) { throw }; Start-Sleep -Milliseconds 250 }
    }
}
function Find-DteWindow($pattern) {
    $dte = [VsDriver]::Dte($ProcessId)
    $windows = Invoke-Com $dte 'Windows' ($B::GetProperty) $null
    $count = Invoke-Com $windows 'Count' ($B::GetProperty) $null
    for ($i = 1; $i -le $count; $i++) {
        $w = Invoke-Com $windows 'Item' ($B::InvokeMethod) @($i)
        if ((Invoke-Com $w 'Caption' ($B::GetProperty) $null) -like $pattern) { return ,$w }
    }
}

if ($PaneWidth) {
    # The pane's real size: a page laid out by emulation instead would centre its dialogs on a
    # width the pane does not have.
    $dte = [VsDriver]::Dte($ProcessId)
    $windows = Invoke-Com $dte 'Windows' ($B::GetProperty) $null
    $count = Invoke-Com $windows 'Count' ($B::GetProperty) $null
    for ($i = 1; $i -le $count; $i++) {
        $w = Invoke-Com $windows 'Item' ($B::InvokeMethod) @($i)
        $caption = Invoke-Com $w 'Caption' ($B::GetProperty) $null
        if ($caption -notlike $Pane) { continue }
        # A docked window in a tab group refuses a width (E_FAIL): float it.
        Invoke-Com $w 'IsFloating' ($B::SetProperty) @($true) | Out-Null
        # Centred in the working area of the screen asked for (else the one the Exp is on), in
        # physical pixels like DTE's.
        [VsDriver]::DpiAware()
        Add-Type -AssemblyName System.Windows.Forms
        $target = if ($Monitor -ge 0) { [System.Windows.Forms.Screen]::AllScreens[$Monitor] }
                  else { [System.Windows.Forms.Screen]::FromHandle((Get-MainHandle)) }
        $area = $target.WorkingArea
        $left = $area.X + [int](($area.Width - $PaneWidth) / 2)
        $top = $area.Y + [int](($area.Height - $PaneHeight) / 2)
        Invoke-Com $w 'Left' ($B::SetProperty) @($left) | Out-Null
        Invoke-Com $w 'Top' ($B::SetProperty) @($top) | Out-Null
        Invoke-Com $w 'Width' ($B::SetProperty) @($PaneWidth) | Out-Null
        Invoke-Com $w 'Height' ($B::SetProperty) @($PaneHeight) | Out-Null
        # The floating frame is a top-level window of its own, titled after the solution, not the
        # pane: any titled window of the Exp but the main one. Moved there if DTE left it elsewhere.
        Start-Sleep -Milliseconds 500
        $mainHandle = Get-MainHandle
        $frames = [VsDriver]::Windows($ProcessId) | ForEach-Object { [IntPtr][long](($_ -split "`t", 2)[0]) } |
            Where-Object { $_ -ne $mainHandle -and [VsDriver]::ClassOf($_) -like 'HwndWrapper*' }
        if (-not $frames) { throw "${caption}: no floating window found after floating it." }
        foreach ($f in $frames) {
            if ([System.Windows.Forms.Screen]::FromHandle($f).DeviceName -ne $target.DeviceName) {
                [VsDriver]::MoveWindow($f, $left, $top, $PaneWidth, $PaneHeight, $true) | Out-Null
                Start-Sleep -Milliseconds 300
            }
            $on = [System.Windows.Forms.Screen]::FromHandle($f).DeviceName
            if ($on -ne $target.DeviceName) { throw "${caption}: floating on $on, not on $($target.DeviceName)." }
        }
        "${caption}: floating ${PaneWidth}x$PaneHeight at $left,$top on $on"
    }
}

if ($Open) {
    $dte = [VsDriver]::Dte($ProcessId)
    $ops = Invoke-Com $dte 'ItemOperations' ($B::GetProperty) $null
    Invoke-Com $ops 'OpenFile' ($B::InvokeMethod) @($Open, '{7651A703-06E5-11D1-8EBD-00A0C90F26EA}') | Out-Null
    if ($Lines) {
        $from, $to = $Lines -split '-'
        $doc = Invoke-Com $dte 'ActiveDocument' ($B::GetProperty) $null
        $sel = Invoke-Com $doc 'Selection' ($B::GetProperty) $null
        Invoke-Com $sel 'MoveToLineAndOffset' ($B::InvokeMethod) @([int]$from, 1, $false) | Out-Null
        Invoke-Com $sel 'MoveToLineAndOffset' ($B::InvokeMethod) @([int]$to, 1, $true) | Out-Null
        Invoke-Com $sel 'EndOfLine' ($B::InvokeMethod) @($true) | Out-Null
    }
}

if ($Invoke) {
    # By AutomationId (a WPF x:Name) or, for a menu item, by its name, in any window of the Exp.
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]
    $match = New-Object System.Windows.Automation.OrCondition(
        (New-Object System.Windows.Automation.PropertyCondition($A::AutomationIdProperty, $Invoke)),
        (New-Object System.Windows.Automation.AndCondition(
            (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, $Invoke)),
            (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)))))
    $target = $null
    for ($t = 0; $t -lt 20 -and -not $target; $t++) {
        $target = $A::RootElement.FindAll($S::Children, [System.Windows.Automation.Condition]::TrueCondition) |
            Where-Object { $_.Current.ProcessId -eq $ProcessId } | ForEach-Object { $_.FindFirst($S::Descendants, $match) } |
            Where-Object { $_ } | Select-Object -First 1
        if (-not $target) { Start-Sleep -Milliseconds 250 }
    }
    if (-not $target) { throw "No control '$Invoke'." }
    $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    # A menu fades in: taken any sooner, it comes out empty.
    Start-Sleep -Milliseconds 1200
}

function Find-InExp($condition) {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]
    $A::RootElement.FindAll($S::Children, [System.Windows.Automation.Condition]::TrueCondition) |
        Where-Object { $_.Current.ProcessId -eq $ProcessId } | ForEach-Object { $_.FindFirst($S::Descendants, $condition) } |
        Where-Object { $_ } | Select-Object -First 1
}

if ($Combo) {
    $id, $text = $Combo -split '=', 2
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]
    $box = Find-InExp (New-Object System.Windows.Automation.PropertyCondition($A::AutomationIdProperty, $id))
    if (-not $box) { throw "No combo box '$id'." }
    $box.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    Start-Sleep -Milliseconds 500
    $item = $box.FindFirst($S::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, $text)))
    if (-not $item) { throw "No item '$text' in '$id'." }
    $item.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    $box.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Collapse()
    Start-Sleep -Milliseconds 1500
}

if ($TreePath) {
    # The rows' own names are their data type's: a row is told by the text it shows. Each level is
    # expanded before the next is looked for, which is when the tree creates its rows.
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]
    $isItem = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::TreeItem)
    $isText = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
    $scope = Find-InExp (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Tree))
    if (-not $scope) { throw 'No tree is open.' }
    $levels = $TreePath -split '/'
    for ($n = 0; $n -lt $levels.Count; $n++) {
        $row = $null
        for ($t = 0; $t -lt 40 -and -not $row; $t++) {
            $row = $scope.FindAll($S::Children, $isItem) |
                Where-Object { (($_.FindAll($S::Children, $isText) | ForEach-Object { $_.Current.Name }) -join ' ') -like $levels[$n] } |
                Select-Object -First 1
            if (-not $row) { Start-Sleep -Milliseconds 250 }
        }
        if (-not $row) { throw "No row '$($levels[$n])' in the tree." }
        if ($n -lt $levels.Count - 1) {
            try { $row.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand() } catch {}
            Start-Sleep -Milliseconds 500
        } else {
            $row.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        }
        $scope = $row
    }
}

if ($Menu) {
    # UI Automation's ExpandCollapse, not keys: nothing has to have the focus. Each level is looked
    # for under the one before, then anywhere (a submenu opens in a popup of its own).
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $A = [System.Windows.Automation.AutomationElement]; $S = [System.Windows.Automation.TreeScope]
    $isItem = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)
    $scope = $A::FromHandle((Get-MainHandle))
    foreach ($name in $Menu -split '/') {
        $item = $null
        for ($t = 0; $t -lt 20 -and -not $item; $t++) {
            $item = $scope.FindAll($S::Descendants, $isItem) | Where-Object { $_.Current.Name -eq $name } | Select-Object -First 1
            if (-not $item) {
                $item = $A::RootElement.FindAll($S::Children, [System.Windows.Automation.Condition]::TrueCondition) |
                    Where-Object { $_.Current.ProcessId -eq $ProcessId } | ForEach-Object { $_.FindAll($S::Descendants, $isItem) } |
                    Where-Object { $_.Current.Name -eq $name } | Select-Object -First 1
            }
            if (-not $item) { Start-Sleep -Milliseconds 250 }
        }
        if (-not $item) { throw "Menu item '$name' not found." }
        $item.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
        Start-Sleep -Milliseconds 600
        $scope = $item
    }
}

if ($ShotMenu) {
    # The open menus are the Exp's untitled top-level windows; the innermost submenu opened last,
    # so it is the first in z-order, which is the order they are listed in.
    [VsDriver]::DpiAware()
    $popup = [VsDriver]::Windows($ProcessId) | Where-Object { ($_ -split "`t", 2)[1] -eq '' } | Select-Object -First 1
    if (-not $popup) { throw 'No menu is open.' }
    # The popup window is larger than the menu by its shadow, which UI Automation counts as part
    # of the menu: -Shadow gives it in logical pixels, side,above,below. The default is a main
    # menu's, measured at 125%; a context menu of the extension's own has none ('0,0,0').
    $handle = [IntPtr][long](($popup -split "`t", 2)[0])
    $f = [VsDriver]::FrameOf($handle)
    $scale = [VsDriver]::ScaleOf($handle)
    $side, $above, $below = $Shadow -split ',' | ForEach-Object { [int]([double]$_ * $scale) }
    [VsDriver]::CaptureRegion($f.L + $side - $Margin, $f.T + $above - $Margin, $f.R - $side + $Margin, $f.B - $below + $Margin, [IO.Path]::GetFullPath($ShotMenu))
    Write-Host "Saved $ShotMenu"
}

if ($FindPane -and -not (Find-DteWindow $FindPane)) { throw "No window captioned '$FindPane'." }

if ($ShotPopup) {
    [VsDriver]::DpiAware()
    $popup = [VsDriver]::Windows($ProcessId) | Where-Object { ($_ -split "`t", 2)[1] -eq '' } | Select-Object -First 1
    if (-not $popup) { throw 'No popup is open.' }
    $f = [VsDriver]::FrameOf([IntPtr][long](($popup -split "`t", 2)[0]))
    [VsDriver]::CaptureRegion($f.L - $Margin, $f.T - $Margin, $f.R + $Margin, $f.B + $Margin, [IO.Path]::GetFullPath($ShotPopup))
    Write-Host "Saved $ShotPopup"
}

if ($ClosePane) {
    $w = Find-DteWindow $ClosePane
    if ($w) { Invoke-Com $w 'Close' ($B::InvokeMethod) @(2) | Out-Null }
}

if ($ClosePopups) {
    # WM_CLOSE, not Esc: a key reaches a popup only while it has the keyboard focus, and a popup
    # left behind by a failed step has lost it.
    foreach ($w in [VsDriver]::Windows($ProcessId)) {
        $h = [IntPtr][long](($w -split "`t", 2)[0])
        if ([VsDriver]::ClassOf($h) -eq 'Popup' -or [VsDriver]::ClassOf($h) -like 'HwndWrapper*' -and ($w -split "`t", 2)[1] -eq '') {
            [VsDriver]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
        }
    }
}

if ($Shot) {
    $windows = [VsDriver]::Windows($ProcessId)
    $match = if ($Title) { $windows | Where-Object { ($_ -split "`t", 2)[1] -like "*$Title*" } | Select-Object -First 1 }
             else { (Get-MainHandle).ToInt64().ToString() + "`t" }
    if (-not $match) { throw "No window titled '$Title'. Open ones:`n$($windows -join "`n")" }
    $handle = [IntPtr][long](($match -split "`t", 2)[0])
    if ($PSBoundParameters.ContainsKey('Pane')) {
        # Floating frames are all titled after the solution, and Windows keeps a background
        # process from bringing one to the front: the frame holding the pane is the one whose size
        # is the pane's.
        [VsDriver]::DpiAware()
        $w = Find-DteWindow $Pane
        if (-not $w) { throw "No window captioned '$Pane'." }
        $width = Invoke-Com $w 'Width' ($B::GetProperty) $null
        $height = Invoke-Com $w 'Height' ($B::GetProperty) $null
        $mainHandle = Get-MainHandle
        $handle = [VsDriver]::Windows($ProcessId) | ForEach-Object { [IntPtr][long](($_ -split "`t", 2)[0]) } |
            Where-Object { $_ -ne $mainHandle -and [VsDriver]::ClassOf($_) -like 'HwndWrapper*' } |
            Sort-Object { $r = [VsDriver]::RectOf($_); [Math]::Abs($r.R - $r.L - $width) + [Math]::Abs($r.B - $r.T - $height) } |
            Select-Object -First 1
        if (-not $handle) { throw "'$Pane' is not floating." }
    }
    if ($FromScreen) { [VsDriver]::CaptureScreen($handle, [IO.Path]::GetFullPath($Shot)) }
    else { [VsDriver]::Capture($handle, [IO.Path]::GetFullPath($Shot)) }
    Write-Host "Saved $Shot"
}
