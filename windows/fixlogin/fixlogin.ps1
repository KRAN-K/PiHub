# PiHub-FixLogin.ps1
# Shows the Windows username Pi Hub needs for this PC, and -- since you're an
# administrator signed in right now -- can set a brand new, known password for
# your account without needing to know the old one. Then saves it straight onto
# this PC's card in Pi Hub itself (not just a local file), so you can see it there.
$ErrorActionPreference = 'Stop'

# Self-elevate if needed, so this also works when double-clicked directly (not just via the .bat).
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Write-Host "Asking Windows for administrator permission..."
  $copy = Join-Path $env:TEMP 'pihub-fixlogin.ps1'
  if ($PSCommandPath -ne $copy) { Copy-Item -LiteralPath $PSCommandPath -Destination $copy -Force }
  Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$copy`""
  exit
}

$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }
$user = $env:USERNAME
$Host.UI.RawUI.WindowTitle = "Pi Hub -- username: $user"

Write-Host ""
Write-Host "=========================================="  -ForegroundColor Cyan
Write-Host " Windows sign-in username: $user" -ForegroundColor Cyan
Write-Host "=========================================="  -ForegroundColor Cyan
Write-Host ""

# Keep a local note of just the username right away, so it's saved even if you say "n" below.
$saveDir = if (Test-Path 'D:\') { 'D:\Claude' } else { Join-Path $env:USERPROFILE 'Claude' }
if (-not (Test-Path $saveDir)) { New-Item -ItemType Directory -Path $saveDir -Force | Out-Null }
$file = Join-Path $saveDir 'pihub-login.txt'
"Windows username: $user`nChecked on: $(Get-Date)" | Set-Content -Path $file
Write-Host "(Also saved just the username to $file, in case you need it again.)"
Write-Host ""

$ans = Read-Host "Set a fresh, known password right now so you have one for sure? (y/n)"
if ($ans -notmatch '^[Yy]') {
  Write-Host ""
  Write-Host "No change made. Username to use in Pi Hub: $user" -ForegroundColor Cyan
  Write-Host "(Use that with Pi Hub's test-only option if you want to try remembering the password instead.)"
  Write-Host ""
  Read-Host "Press Enter to close"
  exit
}

$newPass = Read-Host "Type the new password (it'll show on screen -- you're the only one here)"
if ([string]::IsNullOrWhiteSpace($newPass)) {
  Write-Host "Nothing typed -- no change made." -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit
}

net user $user "$newPass" | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Windows refused that -- try a longer password, or a mix of letters/numbers." -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit
}
Write-Host "Done. Username: $user -- sign-in password is now what you just typed." -ForegroundColor Green

# Update that local file with the full pair now that a password is set.
"Windows username: $user`nWindows password: $newPass`nSet on: $(Get-Date)" | Set-Content -Path $file
Write-Host "Also saved a local copy at $file."
Write-Host ""

# --- Now push it into Pi Hub itself, onto this PC's own card ---
try {
  $ip = (tailscale ip -4 | Select-Object -First 1)
  if (-not $ip) { throw "Could not get this PC's Tailscale address (is Tailscale connected?)." }

  Write-Host "This is a different password from the one above -- your Pi Hub sign-in." -ForegroundColor Cyan
  $hubPass = Read-Host "Pi Hub password"
  $loginBody = @{ password = $hubPass } | ConvertTo-Json
  $login = Invoke-RestMethod -Uri "$Hub/api/login" -Method Post -ContentType 'application/json' -Body $loginBody -TimeoutSec 20
  $headers = @{ Authorization = "Bearer $($login.token)" }

  $hosts = Invoke-RestMethod -Uri "$Hub/api/hosts" -Headers $headers -TimeoutSec 20
  $card = $hosts | Where-Object { $_.host -eq $ip } | Select-Object -First 1
  if (-not $card) { throw "No card in Pi Hub has the address $ip -- is this PC enrolled yet?" }

  $saveBody = @{ id = $card.id; host = $card.host; name = $card.name; os = 'windows'; sshPort = $card.sshPort; vncPort = $card.vncPort; username = $user; authType = 'password'; secret = $newPass } | ConvertTo-Json
  Invoke-RestMethod -Uri "$Hub/api/hosts" -Method Post -Headers $headers -ContentType 'application/json' -Body $saveBody -TimeoutSec 20 | Out-Null
  Write-Host "Saved onto '$($card.name)' in Pi Hub -- open the card there and you'll see it's set." -ForegroundColor Green
} catch {
  Write-Host "Could not save it into Pi Hub automatically: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "You can still do it by hand: tap the Password button on this PC's card -- Username '$user', paste the password above, choose 'Save this password'." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Username to use in Pi Hub: $user" -ForegroundColor Cyan
Read-Host "Press Enter to close"
