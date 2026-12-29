param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')][string]$Slot,
    [switch]$Hold
)
$ErrorActionPreference = 'Stop'
# A disposable namespace with no activation event or registry access.
$name = "Local\BrightspaceContext.Preview.$Slot"
if (!$Hold) {
    try {
        $mutex = [Threading.Mutex]::OpenExisting($name)
        $mutex.Dispose()
        'occupied'
    } catch [Threading.WaitHandleCannotBeOpenedException] {
        'clear'
    }
    return
}
$created = $false
$mutex = [Threading.Mutex]::new($true, $name, [ref]$created)
try {
    if (!$created) { throw 'Fixture already active' }
    [Console]::WriteLine('ready')
    $null = [Console]::ReadLine()
} finally {
    if ($created) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
