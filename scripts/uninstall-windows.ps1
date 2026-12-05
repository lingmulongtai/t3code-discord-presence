[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "T3CodeDiscordPresence"),
  [switch]$RemoveData
)

$ErrorActionPreference = "Stop"

$taskName = "T3 Code Discord Presence"
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Host "Removed scheduled task: $taskName"
}

$targetScript = Join-Path $InstallDir "presence.mjs"
$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -like "*$targetScript*" -or $_.CommandLine -like "*T3CodeDiscordPresence*presence.mjs*"
}
foreach ($proc in $running) {
  Stop-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
  Write-Host "Stopped daemon PID: $($proc.ProcessId)"
}

$legacyStartup = Join-Path ([Environment]::GetFolderPath("Startup")) "T3 Code Discord Presence.vbs"
if (Test-Path -LiteralPath $legacyStartup) {
  Remove-Item -LiteralPath $legacyStartup -Force
  Write-Host "Removed legacy Startup shortcut: $legacyStartup"
}

if ($RemoveData -and (Test-Path -LiteralPath $InstallDir)) {
  Remove-Item -LiteralPath $InstallDir -Recurse -Force
  Write-Host "Removed directory: $InstallDir"
} elseif (Test-Path -LiteralPath $InstallDir) {
  foreach ($name in @("presence.mjs", "launch.vbs", "status.json")) {
    $file = Join-Path $InstallDir $name
    if (Test-Path -LiteralPath $file) {
      Remove-Item -LiteralPath $file -Force
    }
  }
  Write-Host "Uninstalled daemon (kept settings in $InstallDir; pass -RemoveData to delete everything)."
}
