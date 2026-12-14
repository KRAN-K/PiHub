# Pi Hub installer for Windows: Tailscale + OpenSSH Server, then adds this PC to Pi Hub.
$ErrorActionPreference = 'Stop'
$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Write-Host 'Asking for administrator permission...'
  $copy = Join-Path $env:TEMP 'pihub-install.ps1'   # the original is deleted when the .exe exits
  if ($PSCommandPath -ne $copy) { Copy-Item $PSCommandPath $copy -Force }
  Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$copy`""
  exit
}
try {
  Write-Host "`n== 1/4 Tailscale ==" -ForegroundColor Cyan
  $ts = "$env:ProgramFiles\Tailscale\tailscale.exe"
  if (-not (Test-Path $ts)) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      winget install --id Tailscale.Tailscale -e --silent --accept-package-agreements --accept-source-agreements
    } else {
      $f = "$env:TEMP\tailscale-setup.exe"
      Invoke-WebRequest 'https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe' -OutFile $f
      Start-Process $f -ArgumentList '/quiet' -Wait
    }
  }
  if (-not (Test-Path $ts)) { throw 'Tailscale did not install. Install it from tailscale.com/download and run this again.' }
  $ip = (& $ts ip -4 2>$null | Select-Object -First 1)
  if (-not $ip) {
    if ($env:TS_AUTHKEY) {
      Write-Host 'Joining your Tailscale network automatically...'
      & $ts up --auth-key=$env:TS_AUTHKEY
    } else {
      Write-Host 'Sign in to Tailscale in the window or browser that opens (same account as your other devices).'
      & $ts up
    }
    $ip = (& $ts ip -4 2>$null | Select-Object -First 1)
  }
  if (-not $ip) { throw 'Tailscale is not signed in yet. Run this again after signing in.' }
  Write-Host "Tailscale address: $ip"

  Write-Host "`n== 2/4 SSH server ==" -ForegroundColor Cyan
  $cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Select-Object -First 1
  if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap.Name | Out-Null }
  Set-Service -Name sshd -StartupType Automatic
  Start-Service sshd
  if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (22)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
  }

  Write-Host "`n== 3/4 Adding this PC to Pi Hub ==" -ForegroundColor Cyan
  $body = @{ name = $env:COMPUTERNAME; host = $ip; username = $env:USERNAME; sshPort = 22; vncPort = 5900; os = 'windows' } | ConvertTo-Json
  $r = Invoke-RestMethod -Uri "$Hub/api/enroll" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 20
  Write-Host "Added: $($r.name)"

  Write-Host "`n== 4/4 Done ==" -ForegroundColor Green
  Write-Host "In Pi Hub, tap Edit on '$($env:COMPUTERNAME)' and save your Windows account password to use Terminal and Files."
} catch {
  Write-Host "`nSomething went wrong: $($_.Exception.Message)" -ForegroundColor Red
}
Read-Host "`nPress Enter to close"
