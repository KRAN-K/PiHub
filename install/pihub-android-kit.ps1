# Pi Hub kit for Android Pi boxes (KonstaKANG / LineageOS builds). Run from a Windows PC on the same network as the box.
# It uses ADB (the debug connection those builds have) to install Tailscale and screen sharing, grants their permissions,
# reads the box's SSH key, waits while you sign in to Tailscale on the box, then adds the box to Pi Hub for you (it asks for your Pi Hub password, typed in its window).
# 'Continue' on purpose: adb prints normal messages on stderr, which 'Stop' would treat as fatal. Web calls use -ErrorAction Stop.
$ErrorActionPreference = 'Continue'
$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }
$Work = Join-Path $env:TEMP 'pihub-android-kit'
New-Item -ItemType Directory -Force -Path $Work | Out-Null
function Step($t) { Write-Host "`n== $t ==" -ForegroundColor Cyan }
function Fail($t) { Write-Host "`n$t" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

try {
  Step '1/7 ADB (Android debug tool)'
  $adb = Join-Path $Work 'platform-tools\adb.exe'
  if (-not (Test-Path $adb)) {
    Write-Host 'Downloading Google platform-tools...'
    $zip = Join-Path $Work 'pt.zip'
    Invoke-WebRequest 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip -UseBasicParsing -ErrorAction Stop
    Expand-Archive $zip -DestinationPath $Work -Force -ErrorAction Stop
    Remove-Item $zip -Force
  }
  if (-not (Test-Path $adb)) { Fail 'Could not get ADB.' }

  Step '2/7 Connect to the box'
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

  Step '3/7 Download the apps'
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

  Step '4/7 Install the apps on the box'
  & $adb -s $dev install -r $tsApk | Out-Host
  & $adb -s $dev install -r $vncApk | Out-Host

  Step '5/7 Give them their permissions'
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

  Step '6/7 Read the box''s SSH key'
  $keyFile = Join-Path $Work 'my_private_key'
  & $adb -s $dev pull /data/ssh/ssh_host_ed25519_key $keyFile 2>&1 | Out-Host
  $key = ''
  if (Test-Path $keyFile) { $key = (Get-Content $keyFile -Raw).Trim() + "`n"; Remove-Item $keyFile -Force }
  if ($key -notmatch 'PRIVATE KEY') { Fail 'Could not read the SSH key. On the box, turn on Settings > System > Raspberry Pi settings > SSH, then run this again.' }

  Step '7/7 Add the box to Pi Hub'
  Write-Host 'On the box, Tailscale is open. Sign in with your Tailscale account and allow the VPN.'
  Write-Host 'Waiting for the box to join your Tailscale network (up to 5 minutes)...'
  $tsIp = ''
  for ($i = 0; $i -lt 100 -and -not $tsIp; $i++) {
    $addrs = (& $adb -s $dev shell ip -o -4 addr show 2>&1) -join "`n"
    $mm = [regex]::Match($addrs, 'inet (100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+)/')
    if ($mm.Success) { $tsIp = $mm.Groups[1].Value } else { Start-Sleep -Seconds 3 }
  }
  $added = $false
  if ($tsIp) {
    Write-Host "The box's Tailscale address is $tsIp" -ForegroundColor Green
    $name = (Read-Host 'Name for its card in Pi Hub (for example Heatplant Pi 5)').Trim()
    if (-not $name) { $name = $tsIp }
    $sec = Read-Host 'Your Pi Hub password (typed here only; nothing is saved)' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try {
      $pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
      $tok = (Invoke-RestMethod "$Hub/api/login" -Method Post -ContentType 'application/json' -Body (@{ password = $pw } | ConvertTo-Json) -ErrorAction Stop).token
      $hdr = @{ Authorization = "Bearer $tok" }
      $body = @{ name = $name; host = $tsIp; sshPort = 22; vncPort = 5900; username = 'root'; authType = 'key'; secret = $key; os = 'android' } | ConvertTo-Json
      $rec = Invoke-RestMethod "$Hub/api/hosts" -Method Post -Headers $hdr -ContentType 'application/json' -Body $body -ErrorAction Stop
      $added = $true
      Write-Host "Added '$name' to Pi Hub." -ForegroundColor Green
      $t = Invoke-RestMethod "$Hub/api/hosts/$($rec.id)/sshtest" -Method Post -Headers $hdr -ContentType 'application/json' -Body '{}' -ErrorAction Stop
      if ($t.ok) { Write-Host 'Pi Hub logged in to the box over SSH. Open Terminal on its card.' -ForegroundColor Green }
      else { Write-Host "Added, but it cannot log in yet: $($t.reason)" -ForegroundColor Yellow }
    } catch {
      Write-Host "Could not add it automatically: $($_.Exception.Message)" -ForegroundColor Yellow
      Write-Host '(Is this PC connected to Tailscale, and is the Pi Hub password right?)'
    } finally {
      if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
      $pw = $null; $key2 = $null
    }
  } else {
    Write-Host 'The box did not join Tailscale in time.' -ForegroundColor Yellow
  }
  if (-not $added) {
    $key | Set-Clipboard
    Write-Host "`nFallback: the SSH key is on your clipboard. In Pi Hub click 'Add Android Pi', type a name and the box's 100.x address, and paste it (Ctrl+V)." -ForegroundColor Yellow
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
