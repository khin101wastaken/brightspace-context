param(
    [Parameter(Mandatory)][int]$Launcher,
    [Parameter(Mandatory)][ValidateSet('initial','ready','expired','close','sync','saved','register','pause','resumed','resume')][string]$Action
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$window = $null
for ($i = 0; $i -lt 50; $i++) {
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$Launcher AND Name='brightspace-home.exe'"
    if ($child) {
        $window = Get-Process -Id $child.ProcessId
        if ($window.MainWindowHandle -ne 0) { break }
    }
    Start-Sleep -Milliseconds 200
}
if (!$window -or !$window.MainWindowHandle) { throw 'No test window.' }
if ($Action -eq 'close') {
    if (!$window.CloseMainWindow()) { throw 'Preview did not close.' }
    return
}
$root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
function Wait-SessionLabel([string]$text) {
    $match = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty,$text)
    for ($i=0; $i -lt 40; $i++) {
        $control=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$match)
        if ($control) { return $control }
        Start-Sleep -Milliseconds 200
    }
    throw "Missing status: $text"
}
function Invoke-Control([string]$text) {
    $button=Wait-SessionLabel $text
    $button.SetFocus()
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Open-Retrieval {
    Invoke-Control 'Settings'
    $tab = Wait-SessionLabel 'Sync & retrieval'
    $tab.SetFocus()
    $tab.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
}
function Wait-Retrieval([string]$expected) {
    $control = Wait-SessionLabel 'Pause retrieval'
    for ($i=0; $i -lt 50; $i++) {
        if ($control.Current.IsEnabled) {
            $toggle = $null
            if ($control.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
                if ($toggle.Current.ToggleState -eq $expected) { return $toggle }
            }
        }
        Start-Sleep -Milliseconds 150
    }
    $patterns = $control.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }
    throw "Retrieval switch did not reach $expected ($($control.Current.ControlType.ProgrammaticName), $patterns)"
}
if ($Action -in 'pause','resumed','resume') {
    if ($Action -eq 'pause') {
        Open-Retrieval
        (Wait-Retrieval 'Off').Toggle()
        $null = Wait-Retrieval 'On'
        Invoke-Control 'Library'
        $null = Wait-SessionLabel 'Urban garden field guide'
        if ((Wait-SessionLabel 'Sync now').Current.IsEnabled) { throw 'Sync allowed while paused' }
        Open-Retrieval
    } elseif ($Action -eq 'resumed') {
        $null = Wait-Retrieval 'Off'
    } else {
        $null = Wait-Retrieval 'On'
        Invoke-Control 'Activity'
        Invoke-Control 'Resume retrieval'
        Open-Retrieval
        $null = Wait-Retrieval 'Off'
        Invoke-Control 'Integrations'
    }
} elseif ($Action -in 'sync','saved') {
    Invoke-Control 'Home'
    if ($Action -eq 'sync') {
        $null=Wait-SessionLabel 'No semester synced'
        Invoke-Control 'Sync now'
    }
    $null=Wait-SessionLabel 'Demo 2026 Fall'
    $null=Wait-SessionLabel 'Semester synced'
    $null=Wait-SessionLabel 'Demo: Urban Garden Lab'
    $null=Wait-SessionLabel 'Demo: Research Methods'
    Invoke-Control 'Library'
    $null=Wait-SessionLabel 'Urban garden field guide'
    $null=Wait-SessionLabel 'Designing a fair experiment'
    Invoke-Control 'Integrations'
} elseif ($Action -eq 'register') {
    Invoke-Control 'Register demo'
    $null=Wait-SessionLabel 'Registered'
} elseif ($Action -eq 'initial') {
    $null=Wait-SessionLabel 'Unpaired'
    $null=Wait-SessionLabel ('Local demo '+[char]183+' Session unknown')
} else {
    Invoke-Control 'Check connections'
    $expected=if ($Action -eq 'expired') { 'Sign-in required' } else { 'Signed in' }
    $null=Wait-SessionLabel ('Local demo '+[char]183+' '+$expected)
    $null=Wait-SessionLabel 'Connected'
}
