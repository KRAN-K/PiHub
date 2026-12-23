# PiScreen -- view/control a Raspberry Pi (Pi OS or Android) from this Surface Pro.
# A real window with buttons, installs itself to the Start Menu/Desktop on first run,
# and self-elevates. Downloads/installs TigerVNC Viewer and scrcpy itself when needed,
# and auto-configures the direct-Ethernet link's IP address. Updates itself from the
# latest PiScreen.exe published in the Pi Hub GitHub releases.
$ErrorActionPreference = 'Continue'
# PiScreenVersion now tracks the Pi Hub release tag it shipped with (e.g. '3.08' = v3.08),
# instead of its own separate 1.x numbering, so the number in the title bar always matches
# what you see in Pi Hub's own changelog / release list.
$PiScreenVersion = '3.14'

# ---------- self-elevate ----------
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  $copy = Join-Path $env:TEMP 'piscreen.ps1'
  if ($PSCommandPath -ne $copy) { Copy-Item -LiteralPath $PSCommandPath -Destination $copy -Force }
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$copy`"")
  if ($args.Count -gt 0) { $argList += "`"$($args[0])`"" }
  Start-Process powershell -Verb RunAs -ArgumentList $argList
  exit
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PiScreenDwm {
  [DllImport("dwmapi.dll")]
  public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
"@

# ---------- dark theme ----------
$cBg = [Drawing.Color]::FromArgb(32, 32, 32)
$cPanel = [Drawing.Color]::FromArgb(45, 45, 45)
$cText = [Drawing.Color]::FromArgb(230, 230, 230)
$cBorder = [Drawing.Color]::FromArgb(90, 90, 90)
$cOk = [Drawing.Color]::FromArgb(110, 220, 130)
$cWarn = [Drawing.Color]::FromArgb(240, 180, 80)
$cErr = [Drawing.Color]::FromArgb(240, 110, 110)
function Enable-DarkTitleBar($form) {
  try { $v = 1; [PiScreenDwm]::DwmSetWindowAttribute($form.Handle, 20, [ref]$v, 4) | Out-Null } catch {}
}

# ---------- install to a permanent spot + Start Menu/Desktop shortcuts, once ----------
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\PiScreen'
$InstalledExe = Join-Path $InstallDir 'PiScreen.exe'
$OriginalExe = if ($args.Count -gt 0) { $args[0] } else { $null }
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if ($OriginalExe -and (Test-Path $OriginalExe) -and $OriginalExe -ne $InstalledExe) {
  # Compare by content hash, not by timestamp -- a freshly downloaded file's modified time
  # isn't reliably newer than what's already installed, which could otherwise leave an old
  # build running silently even after a new one was downloaded.
  $needCopy = $true
  if (Test-Path $InstalledExe) {
    try { $needCopy = (Get-FileHash $OriginalExe -Algorithm SHA256).Hash -ne (Get-FileHash $InstalledExe -Algorithm SHA256).Hash } catch { $needCopy = $true }
  }
  if ($needCopy) { Copy-Item -LiteralPath $OriginalExe -Destination $InstalledExe -Force -ErrorAction SilentlyContinue }
}
$Marker = Join-Path $InstallDir '.shortcuts-made'
if (-not (Test-Path $Marker) -and (Test-Path $InstalledExe)) {
  try {
    $wsh = New-Object -ComObject WScript.Shell
    foreach ($dir in @([Environment]::GetFolderPath('Desktop')), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')) {
      $lnk = $wsh.CreateShortcut((Join-Path $dir 'PiScreen.lnk'))
      $lnk.TargetPath = $InstalledExe
      $lnk.WorkingDirectory = $InstallDir
      $lnk.Description = 'View/control your Raspberry Pi'
      $lnk.Save()
    }
    New-Item -ItemType File -Path $Marker -Force | Out-Null
  } catch {}
}

$Hub = if ($env:PIHUB_URL) { $env:PIHUB_URL } else { 'https://white.tail675a30.ts.net' }
$Work = if (Test-Path 'D:\') { 'D:\Claude' } else { Join-Path $env:USERPROFILE 'Claude' }
New-Item -ItemType Directory -Force -Path $Work | Out-Null
$Ini = Join-Path $Work 'piscreen.ini'
$ini = @{}
if (Test-Path $Ini) {
  Get-Content $Ini | ForEach-Object { if ($_ -match '^([^=]+)=(.*)$') { $ini[$Matches[1]] = $Matches[2] } }
}
function Save-Ini { ($ini.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) | Set-Content -Path $Ini }
function Prompt-Val($key, $prompt, $default = '') {
  if ($ini[$key]) { return $ini[$key] }
  $v = [Microsoft.VisualBasic.Interaction]::InputBox($prompt, 'PiScreen', $default)
  if (-not $v) { return $null }
  $ini[$key] = $v; Save-Ini
  return $v
}
function Test-Port($addr, $port) {
  try {
    $c = New-Object Net.Sockets.TcpClient
    $r = $c.BeginConnect($addr, $port, $null, $null)
    $ok = $r.AsyncWaitHandle.WaitOne(2000)
    if ($ok) { $c.EndConnect($r) }
    $c.Close()
    return $ok
  } catch { return $false }
}

# ---------- Pi Hub sign-in, shared and cached for the life of this run ----------
# You're asked for your Pi Hub password at most once per time you run PiScreen; after that,
# the session token is kept in memory (never written to disk) and reused automatically by
# the device picker, "View password" and "Reset password".
$script:HubToken = $null

function Show-PasswordPrompt($Title) {
  $dlg = New-Object Windows.Forms.Form
  $dlg.Text = $Title
  $dlg.Size = New-Object Drawing.Size(360, 160)
  $dlg.FormBorderStyle = 'FixedDialog'; $dlg.MaximizeBox = $false; $dlg.MinimizeBox = $false
  $dlg.StartPosition = 'CenterScreen'
  $dlg.BackColor = $cBg; $dlg.ForeColor = $cText; $dlg.Font = $font
  $dlg.Add_Shown({ Enable-DarkTitleBar $dlg })

  $lbl = New-Object Windows.Forms.Label
  $lbl.Text = $Title
  $lbl.Location = New-Object Drawing.Point(15, 15); $lbl.Size = New-Object Drawing.Size(320, 40)
  $dlg.Controls.Add($lbl)
  $pw = New-Object Windows.Forms.TextBox
  $pw.Location = New-Object Drawing.Point(15, 55); $pw.Size = New-Object Drawing.Size(250, 24)
  $pw.PasswordChar = '*'
  $dlg.Controls.Add($pw)
  $show = New-Object Windows.Forms.Button
  $show.Text = 'Show'; $show.Location = New-Object Drawing.Point(270, 54); $show.Size = New-Object Drawing.Size(65, 25)
  Style-Button $show
  $show.Add_Click({ $pw.PasswordChar = if ($pw.PasswordChar -eq '*') { [char]0 } else { '*' } })
  $dlg.Controls.Add($show)

  $result = @{ Val = $null }
  $btnOk = New-Object Windows.Forms.Button
  $btnOk.Text = 'OK'; $btnOk.Location = New-Object Drawing.Point(140, 90); $btnOk.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnOk
  $btnOk.Add_Click({ $result.Val = $pw.Text; $dlg.Close() })
  $dlg.Controls.Add($btnOk)
  $btnCancel = New-Object Windows.Forms.Button
  $btnCancel.Text = 'Cancel'; $btnCancel.Location = New-Object Drawing.Point(240, 90); $btnCancel.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnCancel
  $btnCancel.Add_Click({ $dlg.Close() })
  $dlg.Controls.Add($btnCancel)
  $pw.Add_KeyDown({ if ($_.KeyCode -eq 'Enter') { $result.Val = $pw.Text; $dlg.Close() } })

  $dlg.ShowDialog($form) | Out-Null
  return $result.Val
}

function Get-HubToken {
  if ($script:HubToken) { return $script:HubToken }
  $p = Show-PasswordPrompt 'Pi Hub password (used once per run of PiScreen):'
  if (-not $p) { return $null }
  try {
    $login = Invoke-RestMethod "$Hub/api/login" -Method Post -ContentType 'application/json' -Body (@{ password = $p } | ConvertTo-Json) -TimeoutSec 20
    $script:HubToken = $login.token
    return $script:HubToken
  } catch {
    [Windows.Forms.MessageBox]::Show("Pi Hub login failed: $($_.Exception.Message)", 'PiScreen') | Out-Null
    return $null
  }
}
# Call after a Pi Hub API call fails, passing the error message -- clears the cached token so
# the next attempt asks again, in case it expired or the password was wrong.
function Clear-HubTokenIfAuthError($msg) {
  if ($msg -match '401|Unauthorized') { $script:HubToken = $null }
}
function Get-ThisPCHubCard($Headers) {
  $ip = (tailscale ip -4 | Select-Object -First 1)
  if (-not $ip) { throw 'Could not get this PC''s Tailscale address.' }
  $all = Invoke-RestMethod "$Hub/api/hosts" -Headers $Headers -TimeoutSec 20
  $card = $all | Where-Object { $_.host -eq $ip } | Select-Object -First 1
  if (-not $card) { throw "No card in Pi Hub has the address $ip." }
  return $card
}

# ---------- the window ----------
$form = New-Object Windows.Forms.Form
$form.Text = "PiScreen v$PiScreenVersion"
$form.Size = New-Object Drawing.Size(460, 470)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.BackColor = $cBg
$form.ForeColor = $cText
$font = New-Object Drawing.Font('Segoe UI', 10)
$form.Font = $font
$form.Add_Shown({ Enable-DarkTitleBar $form })

function Set-Status($text, $color = $cText) {
  $statusBox.ForeColor = $color
  $statusBox.Text = $text
  $statusBox.Refresh()
  [Windows.Forms.Application]::DoEvents()
}

function New-Section($title, $y) {
  $box = New-Object Windows.Forms.GroupBox
  $box.Text = $title
  $box.Location = New-Object Drawing.Point(12, $y)
  $box.Size = New-Object Drawing.Size(420, 70)
  $box.ForeColor = $cText
  $box.BackColor = $cBg
  $form.Controls.Add($box)
  return $box
}
function Style-Button($b) {
  $b.BackColor = $cPanel
  $b.ForeColor = $cText
  $b.FlatStyle = 'Flat'
  $b.FlatAppearance.BorderColor = $cBorder
}

$lblUser = New-Object Windows.Forms.Label
$lblUser.Text = "Signed in as: $env:USERNAME"
$lblUser.Location = New-Object Drawing.Point(15, 14)
$lblUser.Size = New-Object Drawing.Size(165, 24)
$lblUser.ForeColor = $cText
$lblUser.Font = New-Object Drawing.Font('Segoe UI', 10, [Drawing.FontStyle]::Bold)
$form.Controls.Add($lblUser)

$btnView = New-Object Windows.Forms.Button
$btnView.Text = 'View password'
$btnView.Location = New-Object Drawing.Point(185, 8)
$btnView.Size = New-Object Drawing.Size(130, 28)
Style-Button $btnView
$form.Controls.Add($btnView)

$btnResetPw = New-Object Windows.Forms.Button
$btnResetPw.Text = 'Reset password'
$btnResetPw.Location = New-Object Drawing.Point(320, 8)
$btnResetPw.Size = New-Object Drawing.Size(125, 28)
Style-Button $btnResetPw
$form.Controls.Add($btnResetPw)

$piBox = New-Section 'Pi OS' 48
$btnWifi = New-Object Windows.Forms.Button
$btnWifi.Text = 'Wi-Fi'
$btnWifi.Location = New-Object Drawing.Point(15, 25)
$btnWifi.Size = New-Object Drawing.Size(165, 32)
Style-Button $btnWifi
$piBox.Controls.Add($btnWifi)

$btnEth = New-Object Windows.Forms.Button
$btnEth.Text = 'Direct Ethernet'
$btnEth.Location = New-Object Drawing.Point(195, 25)
$btnEth.Size = New-Object Drawing.Size(205, 32)
Style-Button $btnEth
$piBox.Controls.Add($btnEth)

$andBox = New-Section 'Android' 128
$btnScrcpy = New-Object Windows.Forms.Button
$btnScrcpy.Text = 'View screen (scrcpy)'
$btnScrcpy.Location = New-Object Drawing.Point(15, 25)
$btnScrcpy.Size = New-Object Drawing.Size(385, 32)
Style-Button $btnScrcpy
$andBox.Controls.Add($btnScrcpy)

$statusBox = New-Object Windows.Forms.Label
$statusBox.Location = New-Object Drawing.Point(15, 213)
$statusBox.Size = New-Object Drawing.Size(420, 130)
$statusBox.Text = 'Ready.'
$statusBox.ForeColor = $cText
$form.Controls.Add($statusBox)

$btnForget = New-Object Windows.Forms.Button
$btnForget.Text = 'Forget saved'
$btnForget.Location = New-Object Drawing.Point(15, 378)
$btnForget.Size = New-Object Drawing.Size(130, 30)
Style-Button $btnForget
$form.Controls.Add($btnForget)

$btnUpdate = New-Object Windows.Forms.Button
$btnUpdate.Text = 'Check for update'
$btnUpdate.Location = New-Object Drawing.Point(155, 378)
$btnUpdate.Size = New-Object Drawing.Size(170, 30)
Style-Button $btnUpdate
$form.Controls.Add($btnUpdate)

$btnClose = New-Object Windows.Forms.Button
$btnClose.Text = 'Close'
$btnClose.Location = New-Object Drawing.Point(335, 378)
$btnClose.Size = New-Object Drawing.Size(105, 30)
Style-Button $btnClose
$btnClose.Add_Click({ $form.Close() })
$form.Controls.Add($btnClose)

# ---------- find or install the viewer apps ----------
function Get-VncViewer {
  if ($ini['VNCVIEWER'] -and (Test-Path $ini['VNCVIEWER'])) { return $ini['VNCVIEWER'] }
  $cmd = Get-Command vncviewer -ErrorAction SilentlyContinue
  if ($cmd) { $ini['VNCVIEWER'] = $cmd.Source; Save-Ini; return $cmd.Source }
  foreach ($p in @("$env:ProgramFiles\TigerVNC\vncviewer.exe", "${env:ProgramFiles(x86)}\TigerVNC\vncviewer.exe")) {
    if (Test-Path $p) { $ini['VNCVIEWER'] = $p; Save-Ini; return $p }
  }
  Set-Status 'No VNC viewer yet -- downloading TigerVNC Viewer...'
  try {
    $out = Join-Path $Work 'TigerVNC-Viewer-Setup.exe'
    $got = $false

    # Primary source: our own PiHub release. CI re-fetches TigerVNC's Windows installer from
    # SourceForge at build time and re-hosts it as a plain release asset, so this is a normal
    # GitHub redirect-and-download -- no SourceForge/Cloudflare bot-check to fight at install time.
    try {
      Invoke-WebRequest 'https://github.com/KRAN-K/PiHub/releases/latest/download/TigerVNC-Viewer-Setup.exe' -OutFile $out -UseBasicParsing -TimeoutSec 30
      $got = $true
    } catch { }

    if (-not $got -or -not (Test-Looks-LikeExe $out)) {
      # Fallback: ask SourceForge directly. This can come back as an HTML "choose a mirror"
      # page instead of the file (seen in practice) -- Test-Looks-LikeExe below catches that.
      $rel = Invoke-RestMethod 'https://sourceforge.net/projects/tigervnc/best_release.json' -Headers @{ 'User-Agent' = 'piscreen' } -TimeoutSec 20
      $win = $rel.platform_releases.windows
      if (-not $win -or -not $win.filename) { throw 'No Windows download found on SourceForge.' }
      $dlUrl = "https://sourceforge.net/projects/tigervnc/files$($win.filename)/download"
      Invoke-WebRequest $dlUrl -OutFile $out -UseBasicParsing -UserAgent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' -MaximumRedirection 10
      $got = $true
    }

    if (-not $got -or -not (Test-Looks-LikeExe $out)) {
      Remove-Item $out -Force -ErrorAction SilentlyContinue
      throw 'The download did not come back as a real installer (got a web page instead). Try again in a moment, or install TigerVNC Viewer yourself from https://sourceforge.net/projects/tigervnc/files/ and re-click Connect.'
    }
    Set-Status "Downloaded. Opening the installer -- click through it once (defaults are fine)..."
    Start-Process $out -Wait
    foreach ($p in @("$env:ProgramFiles\TigerVNC\vncviewer.exe", "${env:ProgramFiles(x86)}\TigerVNC\vncviewer.exe")) {
      if (Test-Path $p) { $ini['VNCVIEWER'] = $p; Save-Ini; return $p }
    }
    Set-Status 'Installed, but could not find vncviewer.exe automatically.' $cWarn
  } catch { Set-Status "Could not download it automatically: $($_.Exception.Message)" $cErr }
  return $null
}

# True only if $Path exists, is a plausible size, and starts with the MZ/PE magic bytes --
# i.e. is actually an executable and not a mirror-chooser or error page saved with a .exe name.
function Test-Looks-LikeExe($Path) {
  if (-not (Test-Path $Path) -or (Get-Item $Path).Length -lt 500KB) { return $false }
  $head = New-Object byte[] 2
  $fs = [System.IO.File]::OpenRead($Path)
  try { [void]$fs.Read($head, 0, 2) } finally { $fs.Close() }
  return ($head[0] -eq 0x4D -and $head[1] -eq 0x5A)
}

function Get-Scrcpy {
  if ($ini['SCRCPY_DIR'] -and (Test-Path (Join-Path $ini['SCRCPY_DIR'] 'scrcpy.exe'))) { return $ini['SCRCPY_DIR'] }
  $guess = Join-Path $Work 'scrcpy'
  if (Test-Path (Join-Path $guess 'scrcpy.exe')) { $ini['SCRCPY_DIR'] = $guess; Save-Ini; return $guess }
  Set-Status 'scrcpy not found -- downloading it (no install needed)...'
  try {
    $rel = Invoke-RestMethod 'https://api.github.com/repos/Genymobile/scrcpy/releases/latest' -Headers @{ 'User-Agent' = 'piscreen' }
    $asset = $rel.assets | Where-Object { $_.name -match 'win64.*\.zip$' } | Select-Object -First 1
    if (-not $asset) { throw 'No win64 build found in the latest release.' }
    $zip = Join-Path $Work $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $zip -UseBasicParsing
    if (Test-Path $guess) { Remove-Item $guess -Recurse -Force }
    Expand-Archive $zip -DestinationPath $guess -Force
    Remove-Item $zip -Force
    $inner = Get-ChildItem $guess -Directory | Select-Object -First 1
    if ($inner -and (Test-Path (Join-Path $inner.FullName 'scrcpy.exe'))) {
      Get-ChildItem $inner.FullName | Move-Item -Destination $guess -Force
      Remove-Item $inner.FullName -Recurse -Force
    }
    if (Test-Path (Join-Path $guess 'scrcpy.exe')) { $ini['SCRCPY_DIR'] = $guess; Save-Ini; return $guess }
    throw 'scrcpy.exe not found after unzipping.'
  } catch { Set-Status "Could not download it automatically: $($_.Exception.Message)" $cErr }
  return $null
}

function Setup-DirectEthernet {
  if ($ini['ETH_ADAPTER']) {
    $a = Get-NetAdapter -Name $ini['ETH_ADAPTER'] -ErrorAction SilentlyContinue
    if ($a -and $a.Status -eq 'Up') {
      $cur = Get-NetIPAddress -InterfaceAlias $a.Name -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq '169.254.50.2' }
      if (-not $cur) { New-NetIPAddress -InterfaceAlias $a.Name -IPAddress 169.254.50.2 -PrefixLength 16 -ErrorAction SilentlyContinue | Out-Null }
      return $true
    }
  }
  Set-Status 'Looking for the UGREEN hub''s Ethernet port...'
  $candidates = Get-NetAdapter | Where-Object {
    $_.Status -eq 'Up' -and $_.InterfaceDescription -notmatch 'Wi-Fi|Wireless|Bluetooth|Virtual|Loopback' -and
    -not (Get-NetIPConfiguration -InterfaceIndex $_.ifIndex -ErrorAction SilentlyContinue).IPv4DefaultGateway
  }
  if (-not $candidates) {
    Set-Status "Couldn't find an Ethernet port with no internet route. Plug the cable into the Pi (and the hub) and try again." $cWarn
    return $false
  }
  $pick = $candidates | Select-Object -First 1
  if (@($candidates).Count -gt 1) {
    $names = ($candidates | ForEach-Object { "$($_.Name) -- $($_.InterfaceDescription)" }) -join "`n"
    $sel = [Microsoft.VisualBasic.Interaction]::InputBox("More than one candidate:`n$names`n`nType the exact Name of the UGREEN hub's port:", 'PiScreen', $pick.Name)
    $match = $candidates | Where-Object { $_.Name -eq $sel } | Select-Object -First 1
    if ($match) { $pick = $match }
  }
  New-NetIPAddress -InterfaceAlias $pick.Name -IPAddress 169.254.50.2 -PrefixLength 16 -ErrorAction SilentlyContinue | Out-Null
  $ini['ETH_ADAPTER'] = $pick.Name; Save-Ini
  Set-Status "Set '$($pick.Name)' to 169.254.50.2 -- saved for next time." $cOk
  return $true
}

function Connect-Vnc($addr) {
  $v = Get-VncViewer
  if (-not $v) { return }
  Set-Status "Checking $addr`:5900 ..."
  if (-not (Test-Port $addr 5900)) {
    Set-Status "Can't reach $addr`:5900 yet.`nOn the Pi (once): sudo raspi-config nonint do_vnc 0`n(Run that from Pi Hub's Terminal on that Pi's card.)" $cWarn
    return
  }
  Set-Status "Connecting to $addr ..." $cOk
  Start-Process $v "$addr`::5900"
}

function Show-HostPicker($OsFilter, $Title, $IniKey) {
  $dlg = New-Object Windows.Forms.Form
  $dlg.Text = $Title
  $dlg.Size = New-Object Drawing.Size(380, 400)
  $dlg.FormBorderStyle = 'FixedDialog'; $dlg.MaximizeBox = $false; $dlg.MinimizeBox = $false
  $dlg.StartPosition = 'CenterParent'
  $dlg.BackColor = $cBg; $dlg.ForeColor = $cText; $dlg.Font = $font
  $dlg.Add_Shown({ Enable-DarkTitleBar $dlg })

  $lblStatus = New-Object Windows.Forms.Label
  $lblStatus.Text = 'Loading your devices from Pi Hub...'
  $lblStatus.Location = New-Object Drawing.Point(15, 15); $lblStatus.Size = New-Object Drawing.Size(320, 40)
  $dlg.Controls.Add($lblStatus)

  $btnReload = New-Object Windows.Forms.Button
  $btnReload.Text = 'Reload'
  $btnReload.Location = New-Object Drawing.Point(15, 58); $btnReload.Size = New-Object Drawing.Size(320, 26)
  Style-Button $btnReload
  $dlg.Controls.Add($btnReload)

  $list = New-Object Windows.Forms.ListBox
  $list.Location = New-Object Drawing.Point(15, 90); $list.Size = New-Object Drawing.Size(320, 200)
  $list.BackColor = $cPanel; $list.ForeColor = $cText; $list.BorderStyle = 'FixedSingle'
  $dlg.Controls.Add($list)

  $lblManual = New-Object Windows.Forms.Label
  $lblManual.Text = 'Address to connect to (pick above, or type one):'
  $lblManual.Location = New-Object Drawing.Point(15, 297); $lblManual.Size = New-Object Drawing.Size(320, 20)
  $dlg.Controls.Add($lblManual)
  $manual = New-Object Windows.Forms.TextBox
  $manual.Location = New-Object Drawing.Point(15, 319); $manual.Size = New-Object Drawing.Size(320, 24)
  if ($ini[$IniKey]) { $manual.Text = $ini[$IniKey] }
  $dlg.Controls.Add($manual)

  $btnOk = New-Object Windows.Forms.Button
  $btnOk.Text = 'Connect'; $btnOk.Location = New-Object Drawing.Point(140, 360); $btnOk.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnOk
  $dlg.Controls.Add($btnOk)
  $btnCancel = New-Object Windows.Forms.Button
  $btnCancel.Text = 'Cancel'; $btnCancel.Location = New-Object Drawing.Point(240, 360); $btnCancel.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnCancel
  $btnCancel.Add_Click({ $dlg.Close() })
  $dlg.Controls.Add($btnCancel)

  $picked = @{ Hosts = @() }
  $load = {
    $list.Items.Clear()
    $lblStatus.ForeColor = $cText; $lblStatus.Text = 'Loading your devices from Pi Hub...'; $lblStatus.Refresh()
    try {
      # No sign-in needed for the bare device list -- just name/address/kind, same as the
      # add-device screen in Pi Hub itself. Your Pi Hub password is only asked for the moment
      # something sensitive is needed (viewing/changing a saved password).
      $all = Invoke-RestMethod "$Hub/api/public/hosts" -TimeoutSec 20
      # Cards made before the "kind of device" field existed have no os set at all -- include
      # those too for Pi OS (Wi-Fi/Ethernet), since they're almost certainly Pi boxes, not Android.
      $picked.Hosts = @($all | Where-Object { -not $OsFilter -or $_.os -eq $OsFilter -or (-not $_.os -and $OsFilter -ne 'android') })
      if (-not $picked.Hosts) {
        $lblStatus.ForeColor = $cWarn; $lblStatus.Text = 'No matching devices are in Pi Hub yet -- type an address below.'
        return
      }
      $lblStatus.ForeColor = $cOk; $lblStatus.Text = "$($picked.Hosts.Count) device(s) found -- pick one, or type an address below."
      foreach ($hh in $picked.Hosts) { $list.Items.Add("$($hh.name)  --  $($hh.host)") | Out-Null }
    } catch {
      $lblStatus.ForeColor = $cErr; $lblStatus.Text = "Could not load devices: $($_.Exception.Message)"
    }
  }
  $btnReload.Add_Click($load)
  $dlg.Add_Shown($load)
  $list.Add_SelectedIndexChanged({
    if ($list.SelectedIndex -ge 0 -and $list.SelectedIndex -lt $picked.Hosts.Count) { $manual.Text = $picked.Hosts[$list.SelectedIndex].host }
  })

  $result = @{ Addr = $null }
  $connect = {
    if ($manual.Text) { $result.Addr = $manual.Text; $ini[$IniKey] = $manual.Text; Save-Ini }
    $dlg.Close()
  }
  $btnOk.Add_Click($connect)
  # Double-clicking a device connects right away instead of needing a separate Connect click,
  # and Enter does the same from anywhere in the dialog (the list or the address field).
  $list.Add_DoubleClick($connect)
  $dlg.AcceptButton = $btnOk
  $dlg.CancelButton = $btnCancel
  $dlg.ShowDialog($form) | Out-Null
  return $result.Addr
}

$btnWifi.Add_Click({
  $addr = Show-HostPicker 'pi' "Choose the Pi (Wi-Fi)" 'PI_WIFI_ADDR'
  if ($addr) { Connect-Vnc $addr }
})
$btnEth.Add_Click({
  if (Setup-DirectEthernet) {
    Set-Status 'Waiting a moment for the link to come up...'
    Start-Sleep -Seconds 3
    Connect-Vnc '169.254.50.1'
  }
})
$btnScrcpy.Add_Click({
  $addr = Show-HostPicker 'android' "Choose the Android device" 'ANDROID_ADDR'
  if (-not $addr) { return }
  $dir = Get-Scrcpy
  if ($dir) {
    Set-Status "Checking $addr`:5555 ..."
    if (Test-Port $addr 5555) {
      & "$dir\adb.exe" connect "$($addr):5555" | Out-Null
      Set-Status "Connecting to $addr ..." $cOk
      Start-Process "$dir\scrcpy.exe"
    } else {
      Set-Status "Can't reach $addr`:5555 yet.`nOn the Android device: Settings > About phone > tap Build number 7 times,`nthen Developer options > Wireless debugging (or ADB over network) > on." $cWarn
    }
  }
})
$btnForget.Add_Click({
  $ini.Clear(); if (Test-Path $Ini) { Remove-Item $Ini }
  Set-Status 'Forgotten. The next button you use will ask again.' $cOk
})
function Invoke-UpdateCheck($Silent) {
  if (-not $Silent) { Set-Status 'Checking GitHub for a newer PiScreen...' }
  try {
    $rel = Invoke-RestMethod 'https://api.github.com/repos/KRAN-K/PiHub/releases/latest' -Headers @{ 'User-Agent' = 'piscreen' } -TimeoutSec 15
    $asset = $rel.assets | Where-Object { $_.name -like 'PiScreen*.exe' } | Select-Object -First 1
    if (-not $asset) { if (-not $Silent) { Set-Status 'No PiScreen.exe in the latest release.' $cErr }; return }
    if ((Test-Path $InstalledExe) -and $asset.size -eq (Get-Item $InstalledExe).Length) {
      if (-not $Silent) { Set-Status "You're already on the latest published build ($($rel.tag_name))." $cOk }
      return
    }
    if ($Silent) {
      Set-Status "An update is available ($($rel.tag_name)) -- click Check for update to install it." $cWarn
      return
    }
    $newExe = Join-Path $InstallDir 'PiScreen.new.exe'
    Invoke-WebRequest $asset.browser_download_url -OutFile $newExe -UseBasicParsing
    Set-Status 'Downloaded. Installing and restarting...' $cOk
    # This process is holding PiScreen.exe open, so the swap happens in a separate,
    # short-lived process after a moment's delay, once this one has closed.
    $swap = "Start-Sleep -Seconds 1; Move-Item -Force '$newExe' '$InstalledExe'; Start-Process '$InstalledExe'"
    Start-Process powershell -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-Command', $swap)
    $form.Close()
  } catch {
    if (-not $Silent) { Set-Status "Could not update: $($_.Exception.Message)" $cErr }
  }
}
$btnUpdate.Add_Click({ Invoke-UpdateCheck $false })
$form.Add_Shown({ Invoke-UpdateCheck $true })

function Show-ResetPassword {
  $dlg = New-Object Windows.Forms.Form
  $dlg.Text = 'Reset password'
  $dlg.Size = New-Object Drawing.Size(360, 300)
  $dlg.FormBorderStyle = 'FixedDialog'
  $dlg.MaximizeBox = $false; $dlg.MinimizeBox = $false
  $dlg.StartPosition = 'CenterParent'
  $dlg.BackColor = $cBg
  $dlg.ForeColor = $cText
  $dlg.Font = $font
  $dlg.Add_Shown({ Enable-DarkTitleBar $dlg })

  $lbl1 = New-Object Windows.Forms.Label
  $lbl1.Text = "Windows account: $env:USERNAME"
  $lbl1.Location = New-Object Drawing.Point(15, 15); $lbl1.Size = New-Object Drawing.Size(320, 22)
  $dlg.Controls.Add($lbl1)

  $lbl2 = New-Object Windows.Forms.Label
  $lbl2.Text = 'New Windows password:'
  $lbl2.Location = New-Object Drawing.Point(15, 50); $lbl2.Size = New-Object Drawing.Size(320, 20)
  $dlg.Controls.Add($lbl2)
  $pw1 = New-Object Windows.Forms.TextBox
  $pw1.Location = New-Object Drawing.Point(15, 72); $pw1.Size = New-Object Drawing.Size(250, 24)
  $pw1.PasswordChar = '*'
  $dlg.Controls.Add($pw1)
  $show1 = New-Object Windows.Forms.Button
  $show1.Text = 'Show'; $show1.Location = New-Object Drawing.Point(270, 71); $show1.Size = New-Object Drawing.Size(65, 25)
  Style-Button $show1
  $show1.Add_Click({ $pw1.PasswordChar = if ($pw1.PasswordChar -eq '*') { [char]0 } else { '*' } })
  $dlg.Controls.Add($show1)

  $lblNote = New-Object Windows.Forms.Label
  $lblNote.Text = "Also saves the new password onto this PC's Pi Hub card. Need to see what's there first? Use View password on the main window."
  $lblNote.Location = New-Object Drawing.Point(15, 105); $lblNote.Size = New-Object Drawing.Size(320, 36)
  $dlg.Controls.Add($lblNote)

  $result = New-Object Windows.Forms.Label
  $result.Location = New-Object Drawing.Point(15, 150); $result.Size = New-Object Drawing.Size(320, 60)
  $dlg.Controls.Add($result)

  $btnSet = New-Object Windows.Forms.Button
  $btnSet.Text = 'Set'; $btnSet.Location = New-Object Drawing.Point(140, 225); $btnSet.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnSet
  $dlg.Controls.Add($btnSet)
  $btnCancel = New-Object Windows.Forms.Button
  $btnCancel.Text = 'Close'; $btnCancel.Location = New-Object Drawing.Point(240, 225); $btnCancel.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnCancel
  $btnCancel.Add_Click({ $dlg.Close() })
  $dlg.Controls.Add($btnCancel)

  $btnSet.Add_Click({
    $newPass = $pw1.Text
    if (-not $newPass) { $result.ForeColor = $cErr; $result.Text = 'Type a new password first.'; return }
    $result.ForeColor = $cText; $result.Text = 'Setting it...'; $result.Refresh(); [Windows.Forms.Application]::DoEvents()
    $user = $env:USERNAME
    net user $user "$newPass" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
      $result.ForeColor = $cErr; $result.Text = 'Windows refused that -- try a longer password, or a mix of letters/numbers.'
      return
    }
    New-Item -ItemType Directory -Force -Path $Work | Out-Null
    "Windows username: $user`nWindows password: $newPass`nSet on: $(Get-Date)" | Set-Content -Path (Join-Path $Work 'pihub-login.txt')
    $result.ForeColor = $cOk; $result.Text = "Done -- $user's Windows password is changed."
    $token = Get-HubToken
    if (-not $token) {
      $result.Text += "`n(Not saved to Pi Hub -- no Pi Hub login.)"
    } else {
      try {
        $headers = @{ Authorization = "Bearer $token" }
        $card = Get-ThisPCHubCard $headers
        $saveBody = @{ id = $card.id; host = $card.host; name = $card.name; os = 'windows'; sshPort = $card.sshPort; vncPort = $card.vncPort; username = $user; authType = 'password'; secret = $newPass } | ConvertTo-Json
        Invoke-RestMethod "$Hub/api/hosts" -Method Post -Headers $headers -ContentType 'application/json' -Body $saveBody -TimeoutSec 20 | Out-Null
        $result.Text += "`nAlso saved onto '$($card.name)' in Pi Hub."
      } catch {
        Clear-HubTokenIfAuthError $_.Exception.Message
        $result.ForeColor = $cWarn
        $result.Text += "`nCould not save it into Pi Hub: $($_.Exception.Message)"
      }
    }
    $pw1.Clear()
  })

  $dlg.ShowDialog($form) | Out-Null
}
function Show-CurrentPassword {
  Set-Status 'Looking up the saved password...'
  $token = Get-HubToken
  if (-not $token) { Set-Status 'Cancelled.'; return }
  try {
    $headers = @{ Authorization = "Bearer $token" }
    $card = Get-ThisPCHubCard $headers
    $saved = Invoke-RestMethod "$Hub/api/hosts/$($card.id)/reveal" -Headers $headers -TimeoutSec 20
    Set-Status "Saved in Pi Hub for '$($card.name)' -- user: $($saved.username)  password: $($saved.password)" $cOk
  } catch {
    Clear-HubTokenIfAuthError $_.Exception.Message
    Set-Status "Could not retrieve it: $($_.Exception.Message)" $cErr
  }
}
$btnView.Add_Click({ Show-CurrentPassword })
$btnResetPw.Add_Click({ Show-ResetPassword })

[Windows.Forms.Application]::Run($form)
