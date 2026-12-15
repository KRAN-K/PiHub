# Pi Hub kit for Android Pi boxes (KonstaKANG / LineageOS builds). Run from a Windows PC on the same network as the box.
# It uses ADB (the debug connection those builds have) to install Tailscale and screen sharing, grants their permissions,
# and copies the box's SSH key to your clipboard so you can add the box in Pi Hub with the "Add Android Pi" button.
# 'Continue' on purpose: adb prints normal messages on stderr, which 'Stop' would treat as fatal. Web calls use -ErrorAction Stop.
$ErrorActionPreference = 'Continue'
$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }
$Work = Join-Path $env:TEMP 'pihub-android-kit'
New-Item -ItemType Directory -Force -Path $Work | Out-Null
function Step($t) { Write-Host "`n== $t ==" -ForegroundColor Cyan }
function Fail($t) { Write-Host "`n$t" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

try {
  Step '1/6 ADB (Android debug tool)'
  $adb = Join-Path $Work 'platform-tools\adb.exe'
  if (-not (Test-Path $adb)) {
    Write-Host 'Downloading Google platform-tools...'
    $zip = Join-Path $Work 'pt.zip'
    Invoke-WebRequest 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip -UseBasicParsing -ErrorAction Stop
    Expand-Archive $zip -DestinationPath $Work -Force -ErrorAction Stop
    Remove-Item $zip -Force
  }
  if (-not (Test-Path $adb)) { Fail 'Could not get ADB.' }

  Step '2/6 Connect to the box'
  Write-Host 'On the box: Settings > System > Raspberry Pi settings, turn ON "ADB" and "SSH".'
  Write-Host 'Its IP address is in Settings > About tablet > IP address.'
  $ip = (Read-Host 'Type the box IP address (for example 192.168.0.100)').Trim()
  if ($ip -notmatch '^[0-9a-zA-Z.\-]+$') { Fail 'That does not look like an address.' }
  $dev = "${ip}:5555"
  & $adb connect "$ip" | Out-Host
  & $adb -s $dev root | Out-Host
  # adb restarts itself as root and drops the connection for a few seconds, so reconnect and retry
  $id = ''
  for ($i = 0; $i -lt 6 -and $id -notmatch 'uid=0'; $i++) {
    Start-Sleep -Seconds 3
    & $adb connect "$ip" | Out-Null
    $id = (& $adb -s $dev shell id 2>&1) -join ' '
  }
  if ($id -notmatch 'uid=0') { Fail "Could not get root on the box ($id). On the box, also turn on Settings > System > Developer options > Rooted debugging, then run this again." }
  Write-Host 'Connected as root.' -ForegroundColor Green

  Step '3/6 Download the apps'
  $tsPage = (Invoke-WebRequest 'https://pkgs.tailscale.com/stable/' -UseBasicParsing -ErrorAction Stop).Content
  $m = [regex]::Match($tsPage, 'tailscale-android-universal-[0-9.]+\.apk')
  if (-not $m.Success) { Fail 'Could not find the Tailscale download.' }
  $tsApk = Join-Path $Work 'tailscale.apk'
  Invoke-WebRequest "https://pkgs.tailscale.com/stable/$($m.Value)" -OutFile $tsApk -UseBasicParsing -ErrorAction Stop
  $rel = Invoke-RestMethod 'https://api.github.com/repos/bk138/droidVNC-NG/releases/latest' -ErrorAction Stop -Headers @{ 'User-Agent' = 'pihub-kit' }
  $asset = $rel.assets | Where-Object { $_.name -like '*.apk' } | Select-Object -First 1
  if (-not $asset) { Fail 'Could not find the screen-sharing app download.' }
  $vncApk = Join-Path $Work 'droidvnc.apk'
  Invoke-WebRequest $asset.browser_download_url -OutFile $vncApk -UseBasicParsing -ErrorAction Stop

  Step '4/6 Install the apps on the box'
  & $adb -s $dev install -r $tsApk | Out-Host
  & $adb -s $dev install -r $vncApk | Out-Host

  Step '5/6 Give them their permissions'
  # Tailscale may set up its VPN, and screen sharing may capture the screen, read input and post notifications
  & $adb -s $dev shell appops set com.tailscale.ipn ACTIVATE_VPN allow | Out-Null
  & $adb -s $dev shell appops set net.christianbeier.droidvnc_ng PROJECT_MEDIA allow | Out-Null
  & $adb -s $dev shell pm grant net.christianbeier.droidvnc_ng android.permission.POST_NOTIFICATIONS 2>$null | Out-Null
  & $adb -s $dev shell appops set net.christianbeier.droidvnc_ng POST_NOTIFICATION allow 2>$null | Out-Null
  $svc = 'net.christianbeier.droidvnc_ng/.InputService'
  $cur = ((& $adb -s $dev shell settings get secure enabled_accessibility_services) -join '').Trim()
  if ($cur -eq 'null' -or $cur -eq '') { $new = $svc } elseif ($cur -like "*$svc*") { $new = $cur } else { $new = "${cur}:$svc" }
  & $adb -s $dev shell settings put secure enabled_accessibility_services $new | Out-Null
  & $adb -s $dev shell settings put secure accessibility_enabled 1 | Out-Null
  # open Tailscale on the box so you can sign in
  & $adb -s $dev shell monkey -p com.tailscale.ipn -c android.intent.category.LAUNCHER 1 2>$null | Out-Null

  Step '6/6 Copy the SSH key for Pi Hub'
  $keyFile = Join-Path $Work 'my_private_key'
  & $adb -s $dev pull /data/ssh/ssh_host_ed25519_key $keyFile 2>&1 | Out-Host
  if (Test-Path $keyFile) {
    Get-Content $keyFile -Raw | Set-Clipboard
    Remove-Item $keyFile -Force
    Write-Host 'The box''s SSH key is now on your clipboard (and the file is deleted).' -ForegroundColor Green
  } else {
    Write-Host 'Could not read the SSH key. Is "SSH" turned on in Raspberry Pi settings? Turn it on and run this again.' -ForegroundColor Yellow
  }
  & $adb disconnect | Out-Null

  Write-Host "`nDone with the box. Now:" -ForegroundColor Green
  Write-Host ' 1. On the box, Tailscale is open: sign in with your Tailscale account and allow the VPN. Note its 100.x address.'
  Write-Host " 2. In Pi Hub ($Hub), click 'Add Android Pi', type a name and that 100.x address, and paste the key (Ctrl+V)."
  Write-Host ' 3. After pasting, clear it: press Win+V, then Clear all (so the key is not left in your clipboard history).'
  Write-Host ' 4. On the box, turn ADB off again (Raspberry Pi settings).'
  Start-Process $Hub
} catch {
  Fail "Something went wrong: $($_.Exception.Message)"
}
Read-Host "`nPress Enter to close"
