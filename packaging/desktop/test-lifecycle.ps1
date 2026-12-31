param(
    [Parameter(Mandatory)][int]$Launcher,
    [Parameter(Mandatory)][ValidateSet('owned','existing','enable','disable','close','quit','observe','restore','tray-open','tray-quit','tray-icon','saved-on','turn-off','saved-off','invalid')][string]$Action,
    [int]$Target,
    [long]$Handle
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$query = "ParentProcessId=$Launcher AND Name='brightspace-home.exe'"
if ($Target) { $query += " AND ProcessId=$Target" }
for ($i=0; $i -lt 60; $i++) {
    $child = Get-CimInstance Win32_Process -Filter $query
    if ($child) {
        $window = Get-Process -Id $child.ProcessId
        if ($window.MainWindowHandle -or $Handle) { break }
    }
    Start-Sleep -Milliseconds 150
}
if (!$window) { throw 'Missing test window' }
if ($Handle) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PreviewWindow {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool GetMenuItemRect(IntPtr window, IntPtr menu, int index, out Rect rect);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long point);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out long point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(int flags, int x, int y, int data, IntPtr extra);
    public struct Rect { public int left, top, right, bottom; }
    public struct IconId {
        public int size;
        public IntPtr window;
        public uint id;
        public Guid guid;
    }
    [DllImport("shell32.dll")] public static extern int Shell_NotifyIconGetRect(ref IconId icon, out Rect rect);
    public static string IconBounds(IntPtr window) {
        // The sole tray-icon 0.27.0 icon in a new preview process uses id 1.
        var icon = new IconId { size = Marshal.SizeOf<IconId>(), window = window, id = 1 };
        Rect bounds;
        int result = Shell_NotifyIconGetRect(ref icon, out bounds);
        if (result != 0) return "unavailable " + result.ToString("X8");
        if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return "empty";
        return "registered";
    }
    public static void Click(IntPtr popup, IntPtr menu, int index) {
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
            System.Threading.Thread.Sleep(100);
        } finally {
            SetCursorPos((int)original, (int)(original >> 32));
        }
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetMenuString(IntPtr menu, uint index, System.Text.StringBuilder text, int length, uint flags);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int mode);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
}
'@
    $processId = 0
    $null = [PreviewWindow]::GetWindowThreadProcessId($Handle, [ref]$processId)
    if ($processId -ne $window.Id) { throw 'Preview window identity changed' }
    if ($Action -like 'tray-*') {
        function Find-PreviewWindow([string]$class) {
            $candidate = [IntPtr]::Zero
            do {
                $candidate = [PreviewWindow]::FindWindowEx(0, $candidate, $class, $null)
                if (!$candidate) { return }
                $ownerId = 0
                $null = [PreviewWindow]::GetWindowThreadProcessId($candidate, [ref]$ownerId)
            } until ($ownerId -eq $window.Id)
            return $candidate
        }
        # tray-icon 0.27.0 receives WM_RBUTTONUP on its own callback window.
        $tray = Find-PreviewWindow 'tray_icon_app'
        if ($Action -eq 'tray-icon') {
            if (!$tray) { throw 'Missing tray callback' }
            [PreviewWindow]::IconBounds($tray)
            return
        }
        if (!$tray -or ![PreviewWindow]::PostMessage($tray, 6002, 0, 0x205)) { throw 'Missing tray callback' }
        for ($i=0; $i -lt 40; $i++) {
            $popup = Find-PreviewWindow '#32768'
            if ($popup -and [PreviewWindow]::IsWindowVisible($popup)) { break }
            Start-Sleep -Milliseconds 100
        }
        if (!$popup -or ![PreviewWindow]::IsWindowVisible($popup)) { throw 'Missing native tray menu' }
        $menu = [PreviewWindow]::SendMessage($popup, 0x1e1, 0, 0)
        $labels = foreach ($index in 0,1) {
            $text = [Text.StringBuilder]::new(80)
            $null = [PreviewWindow]::GetMenuString($menu, $index, $text, 80, 0x400)
            $text.ToString()
        }
        if (($labels -join '|') -ne 'Open preview|Quit preview') { throw "Unexpected tray menu $labels" }
        [PreviewWindow]::Click($popup, $menu, [int]($Action -eq 'tray-quit'))
        return
    }
    if ($Action -eq 'observe') {
        if ([PreviewWindow]::IsWindowVisible($Handle)) { 'visible' } else { 'hidden' }
        return
    }
    if ($Action -eq 'restore') {
        $null = [PreviewWindow]::ShowWindowAsync($Handle, 5)
        $Action = 'quit'
    }
} else {
    $Handle = $window.MainWindowHandle
}
if (!$Handle) { throw 'Test window is missing' }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($Handle)
function Wait-Control([string]$name) {
    $match = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty,$name)
    for ($i=0; $i -lt 50; $i++) {
        $control = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$match)
        if ($control) { return $control }
        Start-Sleep -Milliseconds 150
    }
    throw "Missing control $name"
}
function Invoke-Control([string]$name) {
    $button = Wait-Control $name
    $button.SetFocus()
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Toggle-Background {
    $control = Wait-Control 'Keep running when the window closes'
    $control.SetFocus()
    $control.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
}
switch ($Action) {
    'owned' {
        $null = Wait-Control 'Started by this preview'
        "$($window.Id):$Handle"
    }
    'existing' {
        $null = Wait-Control 'Using existing companion'
        "$($window.Id):$Handle"
    }
    { $_ -in 'enable','disable' } {
        Invoke-Control 'Settings'
        $null = Wait-Control 'Background off'
        Toggle-Background
        $null = Wait-Control ('Background on '+[char]183+' Use the tray to reopen')
        if ($Action -eq 'disable') {
            Toggle-Background
            $null = Wait-Control 'Background off'
        }
    }
    { $_ -in 'saved-on','turn-off' } {
        Invoke-Control 'Settings'
        $null = Wait-Control ('Background on '+[char]183+' Use the tray to reopen')
        if ($Action -eq 'turn-off') {
            Toggle-Background
            $null = Wait-Control 'Background off'
        }
    }
    'saved-off' {
        Invoke-Control 'Settings'
        $null = Wait-Control 'Background off'
    }
    'invalid' {
        Invoke-Control 'Settings'
        $null = Wait-Control 'Background preference unavailable.'
        $control = Wait-Control 'Keep running when the window closes'
        if ($control.Current.IsEnabled) { throw 'Invalid preference can be overwritten' }
    }
    'close' {
        if (!$window.CloseMainWindow()) { throw 'Close request failed' }
    }
    'quit' { Invoke-Control 'Quit preview' }
}
