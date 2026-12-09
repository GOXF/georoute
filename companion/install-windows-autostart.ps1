<#
.SYNOPSIS
  Install or uninstall the GeoRoute Companion Bridge silent logon background task on Windows.
.DESCRIPTION
  Registers a per-user Windows Scheduled Task ("GeoRoute-Companion-Bridge") that starts
  companion/mihomo-bridge.mjs via native conhost.exe --headless at user logon (zero console
  window, auto-restarts on failure, stays cleanly in standby when Clash / Mihomo is closed).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\companion\install-windows-autostart.ps1
  powershell -ExecutionPolicy Bypass -File .\companion\install-windows-autostart.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$TaskName = "GeoRoute-Companion-Bridge"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BridgeScript = Join-Path $ScriptDir "mihomo-bridge.mjs"

if ($Uninstall) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed scheduled task '$TaskName'."
  } else {
    Write-Host "Scheduled task '$TaskName' is not installed."
  }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*mihomo-bridge.mjs*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  exit 0
}

if (-not (Test-Path $BridgeScript)) {
  throw "Bridge script not found at: $BridgeScript"
}

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  throw "Node.js (node.exe) was not found in PATH. Install Node.js 18+ first."
}
$NodePath = $NodeCmd.Source
$ConhostPath = Join-Path $env:SystemRoot "System32\conhost.exe"
$WorkDir = Split-Path -Parent $ScriptDir

# Stop any previously running bridge instance to avoid port conflicts
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like "*mihomo-bridge.mjs*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$Action = New-ScheduledTaskAction `
  -Execute $ConhostPath `
  -Argument "--headless `"$NodePath`" `"$BridgeScript`"" `
  -WorkingDirectory $WorkDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "GeoRoute Companion Bridge (local 127.0.0.1:19098 Mihomo ruleset sync & exit-IP probe helper)" `
  -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Milliseconds 1200
try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:19098/health" -TimeoutSec 3
  Write-Host "GeoRoute Companion Bridge installed and running silently in background!"
  Write-Host ("Health: ok={0}, mihomoConnected={1}, probeReady={2}, ruleSetCount={3}" -f `
    $health.ok, $health.mihomoConnected, $health.probeReady, $health.ruleSetCount)
} catch {
  Write-Warning "Scheduled task registered and started, but http://127.0.0.1:19098/health did not respond within 3s: $_"
}
