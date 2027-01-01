param(
    [Parameter(Mandatory)][ValidateSet(
        'probe-legacy',
        'hold-mutex',
        'inspect-msgbox',
        'wait-window',
        'wait-hidden-window',
        'check-production-ui',
        'toggle-background',
        'toggle-startup',
        'click-quit',
        'close-window',
        'observe-window',
        'tray-menu',
        'tray-open',
        'tray-quit',
        'child-workers',
        'run-key',
        'live-tray-pids'
    )][string]$Action,
    [int]$TargetPid = 0,
    [long]$Handle = 0,
    [string]$InstallDir = '',
    [string]$ExpectedVersion = '',
    [string]$ExpectedBackground = ''
)

$ErrorActionPreference = 'Stop'

if ($Action -eq 'run-key') {
    $subKey = 'Software\Microsoft\Windows\CurrentVersion\Run'
    $name = 'BrightspaceContextCompanion'
    $key = $null
    try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($subKey, $false)
        if ($null -eq $key) {
            [PSCustomObject]@{ readable = $true; exists = $false; value = $null } | ConvertTo-Json -Compress
            return
        }
        $val = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if ($null -eq $val) {
            [PSCustomObject]@{ readable = $true; exists = $false; value = $null } | ConvertTo-Json -Compress
            return
        }
        [PSCustomObject]@{ readable = $true; exists = $true; value = [string]$val } | ConvertTo-Json -Compress
    } catch {
        [PSCustomObject]@{ readable = $false; exists = $false; value = $null; error = 'read_failed' } | ConvertTo-Json -Compress
    } finally {
        if ($null -ne $key) { $key.Dispose() }
    }
    return
}

if ($Action -eq 'live-tray-pids') {
    $rows = @(Get-CimInstance Win32_Process -Filter "Name='Brightspace Context.exe'" -OperationTimeoutSec 5 |
        Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ne (Join-Path $InstallDir 'Brightspace Context.exe')) } |
        Sort-Object ProcessId |
        ForEach-Object { [PSCustomObject]@{ pid = [int]$_.ProcessId; path = [string]$_.ExecutablePath } })
    ConvertTo-Json -InputObject $rows -Compress
    return
}

if ($Action -eq 'probe-legacy') {
    $user = [Environment]::UserName
    $mutexName = "Local\BrightspaceContext.$user"
    $mutex = 'unknown'
    try {
        $m = [Threading.Mutex]::OpenExisting($mutexName, [Security.AccessControl.MutexRights]::Synchronize)
        $m.Dispose()
        $mutex = 'occupied'
    } catch [Threading.WaitHandleCannotBeOpenedException] {
        $mutex = 'clear'
    } catch [UnauthorizedAccessException] {
        $mutex = 'occupied'
    }
    $listener = 'unknown'
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync('127.0.0.1', 47653)
        if ($task.Wait(3500)) {
            $listener = 'occupied'
        } else {
            $listener = 'unknown'
        }
    } catch {
        $inner = $_.Exception
        while ($inner.InnerException) { $inner = $inner.InnerException }
        if ($inner -is [System.Net.Sockets.SocketException] -and $inner.NativeErrorCode -eq 10061) {
            $listener = 'clear'
        } else {
            $listener = 'unknown'
        }
    } finally {
        $client.Dispose()
    }
    [PSCustomObject]@{ mutex = $mutex; listener = $listener } | ConvertTo-Json -Compress
    return
}

if ($Action -eq 'hold-mutex') {
    $user = [Environment]::UserName
    $mutexName = "Local\BrightspaceContext.$user"
    $created = $false
    $m = New-Object System.Threading.Mutex($false, $mutexName, [ref]$created)
    if (-not $created) {
        $m.Dispose()
        throw 'Refusing to hold pre-existing legacy mutex.'
    }
    try {
        [Console]::Out.WriteLine('ready')
        [Console]::Out.Flush()
        $null = [Console]::In.ReadLine()
    } finally {
        $m.Dispose()
    }
    return
}

if ($Action -eq 'child-workers') {
    $nodePath = Join-Path $InstallDir 'runtime\node.exe'
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$TargetPid AND Name='node.exe'" -OperationTimeoutSec 5 |
        Where-Object { $_.ExecutablePath -eq $nodePath } |
        ForEach-Object { [int]$_.ProcessId })
    ConvertTo-Json -InputObject $children -Compress
    return
}

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class TauriWin32 {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder sb, int max);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool GetMenuItemRect(IntPtr hwnd, IntPtr menu, int index, out Rect rect);
    [DllImport("user32.dll")] public static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetMenuString(IntPtr menu, uint index, StringBuilder text, int length, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long point);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out long point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(int flags, int x, int y, int data, IntPtr extra);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int processId);
    public struct Rect { public int left, top, right, bottom; }

    public static IntPtr FindAppWindow(int targetPid, bool includeHidden) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hwnd, _) => {
            int owner = 0;
            GetWindowThreadProcessId(hwnd, out owner);
            if (owner != targetPid) return true;
            if (!includeHidden && !IsWindowVisible(hwnd)) return true;
            if (GetWindow(hwnd, 4) != IntPtr.Zero) return true; // skip owned popups/dialogs
            var cls = new StringBuilder(128);
            GetClassName(hwnd, cls, cls.Capacity);
            string clsName = cls.ToString();
            if (clsName == "tray_icon_app" || clsName == "#32770" || clsName == "#32768" || clsName == "IME" || clsName == "MSCTFIME UI")
                return true;
            var title = new StringBuilder(256);
            GetWindowText(hwnd, title, title.Capacity);
            if (title.ToString().StartsWith("Brightspace Context", StringComparison.Ordinal)) {
                found = hwnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static IntPtr FindTopByClass(int targetPid, string className) {
        IntPtr candidate = IntPtr.Zero;
        while (true) {
            candidate = FindWindowEx(IntPtr.Zero, candidate, className, null);
            if (candidate == IntPtr.Zero) return IntPtr.Zero;
            int owner = 0;
            GetWindowThreadProcessId(candidate, out owner);
            if (owner == targetPid) return candidate;
        }
    }

    public static string ReadDialogStaticText(IntPtr dialog) {
        var parts = new List<string>();
        EnumChildWindows(dialog, (child, _) => {
            var cls = new StringBuilder(64);
            GetClassName(child, cls, cls.Capacity);
            if (cls.ToString() == "Static") {
                var text = new StringBuilder(1024);
                if (GetWindowText(child, text, text.Capacity) > 0) {
                    var value = text.ToString().Trim();
                    if (value.Length > 0) parts.Add(value);
                }
            }
            return true;
        }, IntPtr.Zero);
        return string.Join(" ", parts);
    }

    public static void ClickMenu(IntPtr popup, IntPtr menu, int index) {
        Rect rect;
        long original;
        if (!GetMenuItemRect(IntPtr.Zero, menu, index, out rect) || !GetCursorPos(out original))
            throw new Exception("Missing menu bounds");
        int x = (rect.left + rect.right) / 2, y = (rect.top + rect.bottom) / 2;
        long point = ((long)y << 32) | (uint)x;
        try {
            if (!SetCursorPos(x, y) || WindowFromPoint(point) != popup)
                throw new Exception("Menu item is obscured");
            mouse_event(2, 0, 0, 0, IntPtr.Zero);
            mouse_event(4, 0, 0, 0, IntPtr.Zero);
            System.Threading.Thread.Sleep(120);
        } finally {
            SetCursorPos((int)original, (int)(original >> 32));
        }
    }
}
'@

if ($Action -eq 'inspect-msgbox') {
    for ($i = 0; $i -lt 100; $i++) {
        $dlg = [TauriWin32]::FindTopByClass($TargetPid, '#32770')
        if ($dlg -ne [IntPtr]::Zero -and [TauriWin32]::IsWindowVisible($dlg)) {
            $title = [Text.StringBuilder]::new(256)
            $null = [TauriWin32]::GetWindowText($dlg, $title, $title.Capacity)
            $body = [TauriWin32]::ReadDialogStaticText($dlg)
            $okBtn = [TauriWin32]::FindWindowEx($dlg, [IntPtr]::Zero, 'Button', $null)
            if ($okBtn -ne [IntPtr]::Zero) {
                $null = [TauriWin32]::PostMessage($okBtn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
            } else {
                $null = [TauriWin32]::PostMessage($dlg, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
            }
            [PSCustomObject]@{ title = $title.ToString(); body = $body; dismissedBy = $(if ($okBtn -ne [IntPtr]::Zero) { 'button' } else { 'close' }) } | ConvertTo-Json -Compress
            return
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'Native MessageBoxW dialog did not appear.'
}

if ($Action -eq 'observe-window') {
    $hwnd = [IntPtr]$Handle
    if (-not [TauriWin32]::IsWindow($hwnd)) {
        'closed'
        return
    }
    $owner = 0
    $null = [TauriWin32]::GetWindowThreadProcessId($hwnd, [ref]$owner)
    if ($owner -ne $TargetPid) { throw 'Window handle owner mismatch.' }
    if ([TauriWin32]::IsWindowVisible($hwnd)) { 'visible' } else { 'hidden' }
    return
}

if ($Action -eq 'wait-window' -or $Action -eq 'wait-hidden-window') {
    $allowHidden = ($Action -eq 'wait-hidden-window')
    for ($i = 0; $i -lt 100; $i++) {
        $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
        if (-not $proc) { throw 'Production process exited before creating a window.' }
        $hwnd = if ($allowHidden) { [TauriWin32]::FindAppWindow($TargetPid, $true) } else { $proc.MainWindowHandle }
        if ($hwnd -ne [IntPtr]::Zero -and $hwnd -ne 0) {
            [PSCustomObject]@{ pid = $proc.Id; handle = [long]$hwnd } | ConvertTo-Json -Compress
            return
        }
        Start-Sleep -Milliseconds 150
    }
    throw 'Production window handle did not appear.'
}

if ($Action -like 'tray-*') {
    $tray = [TauriWin32]::FindTopByClass($TargetPid, 'tray_icon_app')
    if ($tray -eq [IntPtr]::Zero) { throw 'Missing tray callback window.' }
    if (-not [TauriWin32]::PostMessage($tray, 6002, [IntPtr]::Zero, [IntPtr]0x205)) {
        throw 'Could not post tray right-click.'
    }
    $popup = [IntPtr]::Zero
    for ($i = 0; $i -lt 40; $i++) {
        $popup = [TauriWin32]::FindTopByClass($TargetPid, '#32768')
        if ($popup -ne [IntPtr]::Zero -and [TauriWin32]::IsWindowVisible($popup)) { break }
        Start-Sleep -Milliseconds 100
    }
    if ($popup -eq [IntPtr]::Zero -or -not [TauriWin32]::IsWindowVisible($popup)) {
        throw 'Missing native tray popup menu.'
    }
    $menu = [TauriWin32]::SendMessage($popup, 0x1e1, [IntPtr]::Zero, [IntPtr]::Zero)
    $count = [TauriWin32]::GetMenuItemCount($menu)
    $labels = @()
    for ($idx = 0; $idx -lt $count; $idx++) {
        $sb = [Text.StringBuilder]::new(128)
        $null = [TauriWin32]::GetMenuString($menu, [uint32]$idx, $sb, $sb.Capacity, 0x400)
        $labels += $sb.ToString()
    }
    $joined = $labels -join '|'
    if ($joined -ne 'Open Brightspace Context|Setup guide|Quit') {
        throw "Unexpected production tray menu: $joined"
    }
    if ($Action -eq 'tray-menu') {
        $joined
        return
    }
    [TauriWin32]::ClickMenu($popup, $menu, $(if ($Action -eq 'tray-open') { 0 } else { 2 }))
    $joined
    return
}

if ($Action -eq 'close-window') {
    $hwnd = [IntPtr]$Handle
    if (-not [TauriWin32]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
        throw 'WM_CLOSE failed.'
    }
    return
}

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Handle)

function Wait-Control([string]$name, [int]$tries = 60) {
    $match = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $name)
    for ($i = 0; $i -lt $tries; $i++) {
        $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $match)
        if ($el) { return $el }
        Start-Sleep -Milliseconds 150
    }
    throw "Missing control: $name"
}

function Invoke-Control([string]$name) {
    $el = Wait-Control $name
    $el.SetFocus()
    $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Toggle-Control([string]$name) {
    $el = Wait-Control $name
    $el.SetFocus()
    $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
}

switch ($Action) {
    'check-production-ui' {
        $null = Wait-Control 'Local companion'
        $null = Wait-Control 'Managed by this app'
        $null = Wait-Control 'Running'
        $null = Wait-Control 'Unpaired'
        if ($ExpectedVersion) {
            $null = Wait-Control ("Version $ExpectedVersion")
        }
        Invoke-Control 'Settings'
        $null = Wait-Control 'Keep running when the window closes'
        if ($ExpectedBackground -eq 'on') {
            $null = Wait-Control ('Background on ' + [char]183 + ' Use the tray to reopen')
        } else {
            $null = Wait-Control 'Background off'
        }
        if ($ExpectedVersion) {
            $null = Wait-Control ("Version $ExpectedVersion")
        }
        'ok'
    }
    'toggle-background' {
        Invoke-Control 'Settings'
        Toggle-Control 'Keep running when the window closes'
        if ($ExpectedBackground -eq 'on') {
            $null = Wait-Control ('Background on ' + [char]183 + ' Use the tray to reopen')
        } else {
            $null = Wait-Control 'Background off'
        }
        'ok'
    }
    'toggle-startup' {
        Invoke-Control 'Settings'
        Toggle-Control 'Launch at sign-in'
        'ok'
    }
    'click-quit' {
        Invoke-Control 'Settings'
        Invoke-Control 'Quit'
        'ok'
    }
}
