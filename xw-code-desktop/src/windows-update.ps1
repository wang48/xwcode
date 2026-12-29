# This script is read from app.asar and passed to the system PowerShell. It
# must keep running while NSIS replaces the application that started it.
$ErrorActionPreference = 'Stop'
$plan = $env:XW_UPDATE_PLAN | ConvertFrom-Json
Remove-Item Env:XW_UPDATE_WORKER
Remove-Item Env:XW_UPDATE_PLAN
$armed = $false
$exited = $false
$replaced = $false
$next = $null
$backup = $null
$source = $null

function Acknowledge([string]$message) {
    [IO.File]::WriteAllText($plan.ack + '.tmp', $message)
    [IO.File]::Move($plan.ack + '.tmp', $plan.ack)
}

function Start-UpdateProcess([string]$file, [string]$arguments) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $file
    $info.WorkingDirectory = [IO.Path]::GetDirectoryName($file)
    $info.Arguments = $arguments
    $info.UseShellExecute = $false
    # Pin the same profile on both successful relaunch and rollback. The
    # installer is a separate executable and needs no workspace override.
    if ($file -eq $plan.executable) {
        $info.EnvironmentVariables['DSH_DESKTOP_USER_DATA'] = $plan.userData
    }
    return [Diagnostics.Process]::Start($info)
}

try {
    $owner = [Diagnostics.Process]::GetProcessById($plan.ownerPid)
    $null = $owner.Handle
    # Deny replacement or writes to the staged executable from the final hash
    # check through installation. A portable copy is made from this same handle.
    $source = [IO.File]::Open($plan.file, 'Open', 'Read', 'Read')
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($hash.ComputeHash($source)).Replace('-', '') }
    finally { $hash.Dispose() }
    if ($actual -ne $plan.sha256) { throw 'Update checksum does not match.' }
    if ($plan.kind -eq 'portable') {
        $launcher = [Diagnostics.Process]::GetProcessById($plan.launcherPid)
        if ($launcher.MainModule.FileName -ne $plan.executable) { throw 'Portable launcher has changed.' }
        $null = $launcher.Handle
        $directory = [IO.Path]::GetDirectoryName($plan.executable)
        $name = '.xw-update-' + [Guid]::NewGuid().ToString('N')
        $next = [IO.Path]::Combine($directory, $name + '.exe')
        $backup = [IO.Path]::Combine($directory, $name + '.bak')
        $copy = [IO.File]::Open($next, 'CreateNew', 'Write', 'None')
        try { $source.Position = 0; $source.CopyTo($copy); $copy.Flush($true) }
        finally { $copy.Dispose() }
    } elseif ($plan.kind -ne 'nsis' -or $plan.scope -notin @('currentuser', 'allusers')) {
        throw 'Unsupported installation type.'
    }
    Acknowledge 'ready'
    $armed = $true
    if (!$owner.WaitForExit(120000)) { throw 'Application did not finish shutting down.' }
    $exited = $true
    if ($plan.kind -eq 'portable') {
        if (!$launcher.WaitForExit(120000)) { throw 'Portable launcher did not finish shutting down.' }
        [IO.File]::Replace($next, $plan.executable, $backup)
        $replaced = $true
    } else {
        $setup = Start-UpdateProcess $plan.file ('/S --updated /' + $plan.scope)
        $setup.WaitForExit()
        if ($setup.ExitCode -ne 0) { throw ('Installer exit code: ' + $setup.ExitCode) }
        # Some NSIS elevation cancellations return zero without installing.
        $installed = [Diagnostics.FileVersionInfo]::GetVersionInfo($plan.executable).FileVersion
        if ($installed -ne $plan.version) { throw 'Installer did not apply the expected version.' }
    }
    $null = Start-UpdateProcess $plan.executable '--updated'
    if ($replaced) {
        $replaced = $false
        try { [IO.File]::Delete($backup) } catch {}
    }
} catch {
    $message = $_.Exception.Message
    if (!$armed) {
        Acknowledge $message
    } else {
        if ($replaced) {
            try { [IO.File]::Replace($backup, $plan.executable, [NullString]::Value) }
            catch { $message += ' Previous executable saved at ' + $backup }
        }
        try { [IO.File]::WriteAllText([IO.Path]::Combine($plan.userData, 'update-install-error.txt'), $message) } catch {}
        if ($exited -and [IO.File]::Exists($plan.executable)) {
            try { $null = Start-UpdateProcess $plan.executable '' } catch {}
        }
    }
    exit 1
} finally {
    if ($source) { $source.Dispose() }
    if ($next -and [IO.File]::Exists($next)) {
        try { [IO.File]::Delete($next) } catch {}
    }
}
