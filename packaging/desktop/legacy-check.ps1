[CmdletBinding(DefaultParameterSetName = 'Production')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Fixture')]
    [ValidatePattern('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')]
    [string]$FixtureSlot
)
$ErrorActionPreference = 'Stop'
# Read-only existence check. Never acquires the mutex, opens the activation event,
# writes files, accesses the registry, or prints the account name.
if ($PSCmdlet.ParameterSetName -eq 'Fixture') {
    $name = "Local\BrightspaceContext.Preview.$FixtureSlot"
} else {
    $user = [Environment]::UserName
    if ([string]::IsNullOrWhiteSpace($user) -or $user.Length -gt 256 -or $user.IndexOfAny([char[]]@('\', '/')) -ge 0) {
        throw 'Invalid account name'
    }
    foreach ($ch in $user.ToCharArray()) {
        if ([char]::IsControl($ch)) { throw 'Invalid account name' }
    }
    $name = "Local\BrightspaceContext.$user"
}
try {
    $mutex = [Threading.Mutex]::OpenExisting($name, [Security.AccessControl.MutexRights]::Synchronize)
    $mutex.Dispose()
    'occupied'
} catch [Threading.WaitHandleCannotBeOpenedException] {
    'clear'
} catch [UnauthorizedAccessException] {
    'occupied'
}
