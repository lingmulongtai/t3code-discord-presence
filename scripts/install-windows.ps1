[CmdletBinding()]
param(
  [string]$ApplicationId = "",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "T3CodeDiscordPresence")
)

$ErrorActionPreference = "Stop"

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "Node.js (>= 22.5.0) is required. Install it from https://nodejs.org/ and retry."
}
$nodeVersionRaw = (& $nodeCmd.Source -v).Trim().TrimStart("v")
$nodeParts = $nodeVersionRaw.Split(".")
$major = [int]$nodeParts[0]
$minor = if ($nodeParts.Length -gt 1) { [int]$nodeParts[1] } else { 0 }
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 5)) {
  Write-Warning "Detected Node.js v$nodeVersionRaw. Node.js v22.5.0+ is required for built-in node:sqlite."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$srcScript = Join-Path $repoRoot "src\presence.mjs"
$exampleConfig = Join-Path $repoRoot "settings.example.json"
if (-not (Test-Path -LiteralPath $srcScript)) {
  throw "Source script not found: $srcScript"
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$targetScript = Join-Path $InstallDir "presence.mjs"
$settingsPath = Join-Path $InstallDir "settings.json"
$launcherPath = Join-Path $InstallDir "launch.vbs"
$statusPath = Join-Path $InstallDir "status.json"

Copy-Item -LiteralPath $srcScript -Destination $targetScript -Force

if (-not (Test-Path -LiteralPath $settingsPath)) {
  Copy-Item -LiteralPath $exampleConfig -Destination $settingsPath -Force
}

$config = Get-Content -LiteralPath $settingsPath -Raw -Encoding utf8 | ConvertFrom-Json
if ($ApplicationId) {
  if ($ApplicationId -notmatch '^\d{17,20}$') {
    throw "Invalid ApplicationId '$ApplicationId'. Expected a 17-20 digit Discord Application ID."
  }
  $config.applicationId = $ApplicationId
  $config | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $settingsPath -Encoding utf8
} elseif (-not $config.applicationId -or $config.applicationId -eq "YOUR_DISCORD_APPLICATION_ID") {
  if ([Environment]::UserInteractive) {
    $entered = Read-Host "Enter your Discord Application ID (17-20 digits, or press Enter to edit later)"
    if ($entered -and $entered -match '^\d{17,20}$') {
      $config.applicationId = $entered
      $config | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $settingsPath -Encoding utf8
    } else {
      Write-Warning "Edit $settingsPath and set 'applicationId' before expecting Discord updates."
    }
  } else {
    Write-Warning "Edit $settingsPath and set 'applicationId' to your Discord Application ID."
  }
}

$vbs = @"
Set shell = CreateObject("WScript.Shell")
shell.Run """$($nodeCmd.Source)"" ""$targetScript""", 0, True
"@
[System.IO.File]::WriteAllText($launcherPath, $vbs, [System.Text.Encoding]::ASCII)

$taskName = "T3 Code Discord Presence"
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -like "*$targetScript*" -or $_.CommandLine -like "*T3CodeDiscordPresence*presence.mjs*"
}
foreach ($proc in $running) {
  Stop-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 400

$userId = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" -Argument "//B //NoLogo `"$launcherPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description "Background Discord Rich Presence daemon for T3 Code." `
  -Force | Out-Null

Start-ScheduledTask -TaskName $taskName

for ($i = 0; $i -lt 16; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Path -LiteralPath $statusPath) {
    break
  }
}

Write-Host "Installed to: $InstallDir"
Write-Host "Config path:  $settingsPath"
if (Test-Path -LiteralPath $statusPath) {
  Write-Host "Status:"
  Get-Content -LiteralPath $statusPath -Raw -Encoding utf8
}
