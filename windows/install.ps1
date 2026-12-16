# Pi Hub installer for Windows: Tailscale + OpenSSH Server, then adds this PC to Pi Hub.
$ErrorActionPreference = 'Stop'
$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Write-Host 'Asking for administrator permission...'
  $copy = Join-Path $env:TEMP 'pihub-install.ps1'   # the original is deleted when the .exe exits
  if ($PSCommandPath -ne $copy) { Copy-Item $PSCommandPath $copy -Force }
  # extension.crx/update.xml sit next to this script only in the .exe's temp folder; copy them
  # alongside the relaunched script too, so the elevated run (whose $PSScriptRoot is $env:TEMP) can see them.
  foreach ($f in 'extension.crx', 'update.xml') {
    $src = Join-Path $PSScriptRoot $f
    if (Test-Path $src) { Copy-Item $src (Join-Path $env:TEMP $f) -Force }
  }
  Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$copy`""
  exit
}
try {
  Write-Host "`n== 1/5 Tailscale ==" -ForegroundColor Cyan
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

  Write-Host "`n== 2/5 SSH server ==" -ForegroundColor Cyan
  $cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Select-Object -First 1
  if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap.Name | Out-Null }
  Set-Service -Name sshd -StartupType Automatic
  Start-Service sshd
  if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (22)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
  }

  Write-Host "`n== 3/5 Adding this PC to Pi Hub ==" -ForegroundColor Cyan
  $body = @{ name = $env:COMPUTERNAME; host = $ip; username = $env:USERNAME; sshPort = 22; vncPort = 5900; os = 'windows' } | ConvertTo-Json
  $r = Invoke-RestMethod -Uri "$Hub/api/enroll" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 20
  Write-Host "Added: $($r.name)"
} catch {
  Write-Host "`nSomething went wrong: $($_.Exception.Message)" -ForegroundColor Red
}

# -- Chrome extension (own try/catch: the Pi Hub steps above still count as done even if this fails) --
try {
  Write-Host "`n== 4/5 Chrome extension ==" -ForegroundColor Cyan
  $crxSrc = Join-Path $PSScriptRoot 'extension.crx'
  $xmlSrc = Join-Path $PSScriptRoot 'update.xml'
  if (-not (Test-Path $crxSrc) -or -not (Test-Path $xmlSrc)) { throw 'Installer package is missing the extension files.' }
  $extDir = "$env:ProgramData\PiHub\extension"
  New-Item -ItemType Directory -Force -Path $extDir | Out-Null
  Copy-Item $crxSrc (Join-Path $extDir 'extension.crx') -Force
  Copy-Item $xmlSrc (Join-Path $extDir 'update.xml') -Force
  $extId = 'eloahibimodjbhiejnakibicbdhdagbn'
  $updateUrl = "file:///$($extDir -replace '\\','/')/update.xml"
  $polKey = 'HKLM:\SOFTWARE\Policies\Google\Chrome'
  New-Item -Path $polKey -Force | Out-Null
  $listKey = "$polKey\ExtensionInstallForcelist"
  New-Item -Path $listKey -Force | Out-Null
  $existing = @(Get-Item $listKey | Select-Object -ExpandProperty Property | ForEach-Object { (Get-ItemProperty $listKey).$_ })
  $entry = "$extId;$updateUrl"
  if ($existing -notcontains $entry) {
    $nextIndex = ($existing | Measure-Object).Count + 1
    Set-ItemProperty -Path $listKey -Name "$nextIndex" -Value $entry
  }
  Write-Host 'Pi Hub extension will be installed next time Chrome starts (or restart Chrome now).'
} catch {
  Write-Host "`nCould not install the Chrome extension: $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host "`n== 5/5 Done ==" -ForegroundColor Green
Write-Host "In Pi Hub, tap Edit on '$($env:COMPUTERNAME)' and save your Windows account password to use Terminal and Files."
Read-Host "`nPress Enter to close"
