# Run after npm run build:isolated. Target only the child of this launcher.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$slot = [guid]::NewGuid().ToString()
function Test-PreviewWindow([bool]$first) {
    $owner = Start-Process -FilePath (Get-Command node.exe).Source -WorkingDirectory $PSScriptRoot `
        -ArgumentList '--no-use-env-proxy','preview.mjs',$slot,'--temporary' -WindowStyle Hidden -PassThru
    $window = $null
    try {
        for ($attempt = 0; $attempt -lt 60 -and !$owner.HasExited; $attempt++) {
            $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($owner.Id) AND Name='brightspace-home.exe'"
            if ($child) {
                $window = Get-Process -Id $child.ProcessId
                if ($window.MainWindowHandle -ne 0) { break }
            }
            Start-Sleep -Milliseconds 250
        }
        if (!$window -or !$window.MainWindowHandle) { throw 'Preview window did not open.' }
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
        function Wait-PreviewLabel([string]$label) {
            $condition = [System.Windows.Automation.PropertyCondition]::new(
                [System.Windows.Automation.AutomationElement]::NameProperty, $label)
            for ($i = 0; $i -lt 40; $i++) {
                $control = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
                if ($control) { return $control }
                Start-Sleep -Milliseconds 200
            }
            $labels = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } |
                Select-String 'Check|unavailable|Running|companion|Started by'
            throw "Missing preview label: $label (owner=$first, labels=$labels)"
        }
        if ($first) {
            $null = Wait-PreviewLabel 'Started by this preview'
            # Close the second launcher, then refresh through the original window.
            Test-PreviewWindow $false
        } else {
            $null = Wait-PreviewLabel 'Using existing companion'
        }
        $button = Wait-PreviewLabel 'Check connections'
        $null = Wait-PreviewLabel 'Running'
        $null = Wait-PreviewLabel 'Unpaired'
        $button.SetFocus()
        $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $null = Wait-PreviewLabel 'Check complete. '
        $null = Wait-PreviewLabel 'Running'
        $null = Wait-PreviewLabel 'Unpaired'
        foreach ($label in 'Settings','Activity') {
            $control = Wait-PreviewLabel $label
            $control.SetFocus()
            $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            if ($label -eq 'Settings') {
                $tab = Wait-PreviewLabel 'Sync & retrieval'
                $tab.SetFocus()
                $tab.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
            }
            $null = Wait-PreviewLabel 'Retrieval unknown'
        }
    } finally {
        if ($window -and !$window.HasExited) { $null = $window.CloseMainWindow() }
        if (!$owner.WaitForExit(12000)) { throw 'Isolated launcher did not shut down.' }
    }
    if ($owner.ExitCode -ne 0) { throw 'Isolated profile cleanup failed.' }
}
Test-PreviewWindow $true
Write-Output 'Windows owner, existing companion, refresh and shutdown passed.'
