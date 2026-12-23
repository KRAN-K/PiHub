# Pi Hub "fix the SSH key" for an already-added Android Pi box (KonstaKANG / LineageOS).
# Run from a Windows PC on the same network as the box. For when the box's card in Pi Hub
# stopped working because the SSH key it has is gone or wrong (a factory reset, a re-flash,
# or the key was never saved right) -- NOT for setting one up the first time; use
# Install-Android-Pi.cmd / pihub-android-kit.ps1 for that instead.
$ErrorActionPreference = 'Continue'
$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }
$Work = Join-Path $env:TEMP 'pihub-android-kit'
New-Item -ItemType Directory -Force -Path $Work | Out-Null
function Step($t) { Write-Host "`n== $t ==" -ForegroundColor Cyan }
function Fail($t) { Write-Host "`n$t" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

try {
  Step '1/4 ADB (Android debug tool)'
  $adb = Join-Path $Work 'platform-tools\adb.exe'
  if (-not (Test-Path $adb)) {
    Write-Host 'Downloading Google platform-tools...'
    $zip = Join-Path $Work 'pt.zip'
    Invoke-WebRequest 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip -UseBasicParsing -ErrorAction Stop
    Expand-Archive $zip -DestinationPath $Work -Force -ErrorAction Stop
    Remove-Item $zip -Force
  }
  if (-not (Test-Path $adb)) { Fail 'Could not get ADB.' }

  Step '2/4 Connect to the box'
  Write-Host 'On the box: Settings > System > Raspberry Pi settings, turn ON "ADB" (and "SSH" too, if it got turned off).'
  Write-Host 'Its IP address is in Settings > About tablet > IP address (the LAN one, not the 100.x Tailscale one).'
  $ip = (Read-Host 'Type the box LAN IP address (for example 192.168.0.100)').Trim()
  if ($ip -notmatch '^[0-9a-zA-Z.\-]+$') { Fail 'That does not look like an address.' }
  $dev = "${ip}:5555"
  & $adb connect "$ip" | Out-Host
  & $adb -s $dev root | Out-Host
  $id = ''
  for ($i = 0; $i -lt 6 -and $id -notmatch 'uid=0'; $i++) {
    Start-Sleep -Seconds 3
    & $adb connect "$ip" | Out-Null
    $id = (& $adb -s $dev shell id 2>&1) -join ' '
  }
  if ($id -notmatch 'uid=0') { Fail "Could not get root on the box ($id). On the box, also turn on Settings > System > Developer options > Rooted debugging, then run this again." }
  Write-Host 'Connected as root.' -ForegroundColor Green

  Step '3/4 Read the box''s current SSH key'
  $keyFile = Join-Path $Work 'my_private_key'
  if (Test-Path $keyFile) { Remove-Item $keyFile -Force }
  & $adb -s $dev pull /data/ssh/ssh_host_ed25519_key $keyFile 2>&1 | Out-Host
  $key = ''
  if (Test-Path $keyFile) { $key = (Get-Content $keyFile -Raw).Trim() + "`n"; Remove-Item $keyFile -Force }
  if ($key -notmatch 'PRIVATE KEY') { Fail 'Could not read the SSH key. On the box, turn on Settings > System > Raspberry Pi settings > SSH, then run this again.' }
  Write-Host 'Got the key.' -ForegroundColor Green

  Step '4/4 Save it onto the box''s existing card in Pi Hub'
  $sec = Read-Host 'Your Pi Hub password (typed here only; nothing is saved)' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  $saved = $false
  try {
    $pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
    $tok = (Invoke-RestMethod "$Hub/api/login" -Method Post -ContentType 'application/json' -Body (@{ password = $pw } | ConvertTo-Json) -ErrorAction Stop).token
    $hdr = @{ Authorization = "Bearer $tok" }
    $hosts = Invoke-RestMethod "$Hub/api/hosts" -Headers $hdr -ErrorAction Stop
    $androidCards = @($hosts | Where-Object { $_.os -eq 'android' })
    $card = $null
    $tsIp = (& $adb -s $dev shell ip -o -4 addr show 2>&1 | Select-String -Pattern 'inet (100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+)/').Matches |
      ForEach-Object { $_.Groups[1].Value } | Select-Object -First 1
    if ($tsIp) { $card = $androidCards | Where-Object { $_.host -eq $tsIp } | Select-Object -First 1 }
    if (-not $card -and $androidCards.Count -eq 1) { $card = $androidCards[0] }
    if (-not $card -and $androidCards.Count -gt 1) {
      Write-Host "`nMore than one Android card in Pi Hub, and the box's Tailscale address didn't match any of them:"
      for ($i = 0; $i -lt $androidCards.Count; $i++) { Write-Host "  $($i+1). $($androidCards[$i].name)  ($($androidCards[$i].host))" }
      $pick = Read-Host 'Which one is this box? (number, or Enter to skip)'
      if ($pick -match '^\d+$' -and [int]$pick -ge 1 -and [int]$pick -le $androidCards.Count) { $card = $androidCards[[int]$pick - 1] }
    }
    if (-not $card) { throw 'Could not find this box''s card automatically.' }
    $body = @{ id = $card.id; name = $card.name; host = $card.host; os = 'android'; sshPort = $card.sshPort; vncPort = $card.vncPort; username = 'root'; authType = 'key'; secret = $key } | ConvertTo-Json
    Invoke-RestMethod "$Hub/api/hosts" -Method Post -Headers $hdr -ContentType 'application/json' -Body $body -ErrorAction Stop | Out-Null
    $saved = $true
    Write-Host "Saved the new key onto '$($card.name)' in Pi Hub." -ForegroundColor Green
    $t = Invoke-RestMethod "$Hub/api/hosts/$($card.id)/sshtest" -Method Post -Headers $hdr -ContentType 'application/json' -Body '{}' -ErrorAction Stop
    if ($t.ok) { Write-Host 'Pi Hub logged in to the box over SSH -- it works.' -ForegroundColor Green }
    else { Write-Host "Saved, but it still cannot log in: $($t.reason)" -ForegroundColor Yellow }
  } catch {
    Write-Host "Could not save it automatically: $($_.Exception.Message)" -ForegroundColor Yellow
  } finally {
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    $pw = $null
  }
  if (-not $saved) {
    $key | Set-Clipboard
    Write-Host "`nFallback: the new key is on your clipboard. In Pi Hub, Edit the box's card and paste it into the password/key field." -ForegroundColor Yellow
    Write-Host 'Afterward press Win+V and Clear all, so the key is not left in your clipboard history.' -ForegroundColor Yellow
    Start-Process $Hub
  }
  $key = $null
  & $adb disconnect | Out-Null
  Write-Host "`nLast: on the box, turn ADB off again (Settings > System > Raspberry Pi settings)." -ForegroundColor Green
} catch {
  Fail "Something went wrong: $($_.Exception.Message)"
}
Read-Host "`nPress Enter to close"
