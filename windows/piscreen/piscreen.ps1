# PiScreen -- view/control a Raspberry Pi (Pi OS or Android) from this Surface Pro.
# A real window with buttons, installs itself to the Start Menu/Desktop on first run,
# and self-elevates. Downloads/installs TigerVNC Viewer and scrcpy itself when needed,
# and auto-configures the direct-Ethernet link's IP address. Updates itself from the
# latest PiScreen.exe published in the Pi Hub GitHub releases.
$ErrorActionPreference = 'Continue'
$PiScreenVersion = '1.6'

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
  $needCopy = (-not (Test-Path $InstalledExe)) -or ((Get-Item $OriginalExe).LastWriteTime -gt (Get-Item $InstalledExe).LastWriteTime)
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

# ---------- the window ----------
$form = New-Object Windows.Forms.Form
$form.Text = "PiScreen v$PiScreenVersion"
$form.Size = New-Object Drawing.Size(420, 470)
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
  $box.Size = New-Object Drawing.Size(380, 70)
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
$lblUser.Location = New-Object Drawing.Point(15, 12)
$lblUser.Size = New-Object Drawing.Size(255, 24)
$lblUser.ForeColor = $cText
$lblUser.Font = New-Object Drawing.Font('Segoe UI', 10, [Drawing.FontStyle]::Bold)
$form.Controls.Add($lblUser)

$btnResetPw = New-Object Windows.Forms.Button
$btnResetPw.Text = 'Reset password'
$btnResetPw.Location = New-Object Drawing.Point(270, 8)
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
$btnEth.Size = New-Object Drawing.Size(165, 32)
Style-Button $btnEth
$piBox.Controls.Add($btnEth)

$andBox = New-Section 'Android' 128
$btnScrcpy = New-Object Windows.Forms.Button
$btnScrcpy.Text = 'View screen (scrcpy)'
$btnScrcpy.Location = New-Object Drawing.Point(15, 25)
$btnScrcpy.Size = New-Object Drawing.Size(345, 32)
Style-Button $btnScrcpy
$andBox.Controls.Add($btnScrcpy)

$statusBox = New-Object Windows.Forms.Label
$statusBox.Location = New-Object Drawing.Point(15, 213)
$statusBox.Size = New-Object Drawing.Size(380, 130)
$statusBox.Text = 'Ready.'
$statusBox.ForeColor = $cText
$form.Controls.Add($statusBox)

$btnForget = New-Object Windows.Forms.Button
$btnForget.Text = 'Forget saved'
$btnForget.Location = New-Object Drawing.Point(15, 378)
$btnForget.Size = New-Object Drawing.Size(120, 30)
Style-Button $btnForget
$form.Controls.Add($btnForget)

$btnUpdate = New-Object Windows.Forms.Button
$btnUpdate.Text = 'Check for update'
$btnUpdate.Location = New-Object Drawing.Point(145, 378)
$btnUpdate.Size = New-Object Drawing.Size(150, 30)
Style-Button $btnUpdate
$form.Controls.Add($btnUpdate)

$btnClose = New-Object Windows.Forms.Button
$btnClose.Text = 'Close'
$btnClose.Location = New-Object Drawing.Point(300, 378)
$btnClose.Size = New-Object Drawing.Size(95, 30)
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
    $rel = Invoke-RestMethod 'https://api.github.com/repos/TigerVNC/tigervnc/releases/latest' -Headers @{ 'User-Agent' = 'piscreen' }
    $asset = $rel.assets | Where-Object { $_.name -match '^vncviewer64.*\.exe$|^tigervnc64.*\.exe$' } | Select-Object -First 1
    if (-not $asset) { $asset = $rel.assets | Where-Object { $_.name -match '\.exe$' } | Select-Object -First 1 }
    if (-not $asset) { throw 'No Windows download found in the latest release.' }
    $out = Join-Path $Work $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $out -UseBasicParsing
    Set-Status "Downloaded. Opening the installer -- click through it once (defaults are fine)..."
    Start-Process $out -Wait
    foreach ($p in @("$env:ProgramFiles\TigerVNC\vncviewer.exe", "${env:ProgramFiles(x86)}\TigerVNC\vncviewer.exe")) {
      if (Test-Path $p) { $ini['VNCVIEWER'] = $p; Save-Ini; return $p }
    }
    Set-Status 'Installed, but could not find vncviewer.exe automatically.' $cWarn
  } catch { Set-Status "Could not download it automatically: $($_.Exception.Message)" $cErr }
  return $null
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
  $dlg.Size = New-Object Drawing.Size(380, 440)
  $dlg.FormBorderStyle = 'FixedDialog'; $dlg.MaximizeBox = $false; $dlg.MinimizeBox = $false
  $dlg.StartPosition = 'CenterParent'
  $dlg.BackColor = $cBg; $dlg.ForeColor = $cText; $dlg.Font = $font
  $dlg.Add_Shown({ Enable-DarkTitleBar $dlg })

  $lblPw = New-Object Windows.Forms.Label
  $lblPw.Text = 'Pi Hub password (to load your devices):'
  $lblPw.Location = New-Object Drawing.Point(15, 15); $lblPw.Size = New-Object Drawing.Size(320, 20)
  $dlg.Controls.Add($lblPw)
  $pw = New-Object Windows.Forms.TextBox
  $pw.Location = New-Object Drawing.Point(15, 37); $pw.Size = New-Object Drawing.Size(250, 24)
  $pw.PasswordChar = '*'
  $dlg.Controls.Add($pw)
  $showPw = New-Object Windows.Forms.Button
  $showPw.Text = 'Show'; $showPw.Location = New-Object Drawing.Point(270, 36); $showPw.Size = New-Object Drawing.Size(65, 25)
  Style-Button $showPw
  $showPw.Add_Click({ $pw.PasswordChar = if ($pw.PasswordChar -eq '*') { [char]0 } else { '*' } })
  $dlg.Controls.Add($showPw)

  $btnLoad = New-Object Windows.Forms.Button
  $btnLoad.Text = 'Load my devices from Pi Hub'
  $btnLoad.Location = New-Object Drawing.Point(15, 70); $btnLoad.Size = New-Object Drawing.Size(320, 28)
  Style-Button $btnLoad
  $dlg.Controls.Add($btnLoad)

  $list = New-Object Windows.Forms.ListBox
  $list.Location = New-Object Drawing.Point(15, 105); $list.Size = New-Object Drawing.Size(320, 200)
  $list.BackColor = $cPanel; $list.ForeColor = $cText; $list.BorderStyle = 'FixedSingle'
  $dlg.Controls.Add($list)

  $lblManual = New-Object Windows.Forms.Label
  $lblManual.Text = 'Address to connect to (pick above, or type one):'
  $lblManual.Location = New-Object Drawing.Point(15, 312); $lblManual.Size = New-Object Drawing.Size(320, 20)
  $dlg.Controls.Add($lblManual)
  $manual = New-Object Windows.Forms.TextBox
  $manual.Location = New-Object Drawing.Point(15, 334); $manual.Size = New-Object Drawing.Size(320, 24)
  if ($ini[$IniKey]) { $manual.Text = $ini[$IniKey] }
  $dlg.Controls.Add($manual)

  $btnOk = New-Object Windows.Forms.Button
  $btnOk.Text = 'Connect'; $btnOk.Location = New-Object Drawing.Point(140, 375); $btnOk.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnOk
  $dlg.Controls.Add($btnOk)
  $btnCancel = New-Object Windows.Forms.Button
  $btnCancel.Text = 'Cancel'; $btnCancel.Location = New-Object Drawing.Point(240, 375); $btnCancel.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnCancel
  $btnCancel.Add_Click({ $dlg.Close() })
  $dlg.Controls.Add($btnCancel)

  $picked = @{ Hosts = @() }
  $btnLoad.Add_Click({
    $list.Items.Clear()
    try {
      if (-not $pw.Text) { throw 'Type your Pi Hub password first.' }
      $login = Invoke-RestMethod "$Hub/api/login" -Method Post -ContentType 'application/json' -Body (@{ password = $pw.Text } | ConvertTo-Json) -TimeoutSec 20
      $headers = @{ Authorization = "Bearer $($login.token)" }
      $all = Invoke-RestMethod "$Hub/api/hosts" -Headers $headers -TimeoutSec 20
      $picked.Hosts = @($all | Where-Object { -not $OsFilter -or $_.os -eq $OsFilter })
      if (-not $picked.Hosts) { [Windows.Forms.MessageBox]::Show('No matching devices are in Pi Hub yet.', 'PiScreen') | Out-Null; return }
      foreach ($hh in $picked.Hosts) { $list.Items.Add("$($hh.name)  --  $($hh.host)") | Out-Null }
    } catch {
      [Windows.Forms.MessageBox]::Show("Could not load devices: $($_.Exception.Message)", 'PiScreen') | Out-Null
    }
  })
  $list.Add_SelectedIndexChanged({
    if ($list.SelectedIndex -ge 0 -and $list.SelectedIndex -lt $picked.Hosts.Count) { $manual.Text = $picked.Hosts[$list.SelectedIndex].host }
  })

  $result = @{ Addr = $null }
  $btnOk.Add_Click({
    if ($manual.Text) { $result.Addr = $manual.Text; $ini[$IniKey] = $manual.Text; Save-Ini }
    $dlg.Close()
  })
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
    $asset = $rel.assets | Where-Object { $_.name -eq 'PiScreen.exe' } | Select-Object -First 1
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
  $dlg.Size = New-Object Drawing.Size(360, 370)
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

  $lbl3 = New-Object Windows.Forms.Label
  $lbl3.Text = 'Pi Hub password (optional -- also saves it onto this card):'
  $lbl3.Location = New-Object Drawing.Point(15, 105); $lbl3.Size = New-Object Drawing.Size(320, 32)
  $dlg.Controls.Add($lbl3)
  $pw2 = New-Object Windows.Forms.TextBox
  $pw2.Location = New-Object Drawing.Point(15, 140); $pw2.Size = New-Object Drawing.Size(250, 24)
  $pw2.PasswordChar = '*'
  $dlg.Controls.Add($pw2)
  $show2 = New-Object Windows.Forms.Button
  $show2.Text = 'Show'; $show2.Location = New-Object Drawing.Point(270, 139); $show2.Size = New-Object Drawing.Size(65, 25)
  Style-Button $show2
  $show2.Add_Click({ $pw2.PasswordChar = if ($pw2.PasswordChar -eq '*') { [char]0 } else { '*' } })
  $dlg.Controls.Add($show2)

  $btnView = New-Object Windows.Forms.Button
  $btnView.Text = 'View saved password (needs Pi Hub password above)'
  $btnView.Location = New-Object Drawing.Point(15, 172); $btnView.Size = New-Object Drawing.Size(320, 28)
  Style-Button $btnView
  $dlg.Controls.Add($btnView)

  $savedBox = New-Object Windows.Forms.Label
  $savedBox.Location = New-Object Drawing.Point(15, 205); $savedBox.Size = New-Object Drawing.Size(320, 30)
  $savedBox.Font = New-Object Drawing.Font('Consolas', 9)
  $dlg.Controls.Add($savedBox)

  $result = New-Object Windows.Forms.Label
  $result.Location = New-Object Drawing.Point(15, 245); $result.Size = New-Object Drawing.Size(320, 40)
  $dlg.Controls.Add($result)

  $btnSet = New-Object Windows.Forms.Button
  $btnSet.Text = 'Set'; $btnSet.Location = New-Object Drawing.Point(140, 295); $btnSet.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnSet
  $dlg.Controls.Add($btnSet)
  $btnCancel = New-Object Windows.Forms.Button
  $btnCancel.Text = 'Close'; $btnCancel.Location = New-Object Drawing.Point(240, 295); $btnCancel.Size = New-Object Drawing.Size(95, 30)
  Style-Button $btnCancel
  $btnCancel.Add_Click({ $dlg.Close() })
  $dlg.Controls.Add($btnCancel)

  $btnView.Add_Click({
    if (-not $pw2.Text) { $savedBox.ForeColor = $cErr; $savedBox.Text = 'Type your Pi Hub password above first.'; return }
    $savedBox.ForeColor = $cText; $savedBox.Text = 'Looking it up...'; $savedBox.Refresh(); [Windows.Forms.Application]::DoEvents()
    try {
      $ip = (tailscale ip -4 | Select-Object -First 1)
      if (-not $ip) { throw 'Could not get this PC''s Tailscale address.' }
      $login = Invoke-RestMethod "$Hub/api/login" -Method Post -ContentType 'application/json' -Body (@{ password = $pw2.Text } | ConvertTo-Json) -TimeoutSec 20
      $headers = @{ Authorization = "Bearer $($login.token)" }
      $hosts = Invoke-RestMethod "$Hub/api/hosts" -Headers $headers -TimeoutSec 20
      $card = $hosts | Where-Object { $_.host -eq $ip } | Select-Object -First 1
      if (-not $card) { throw "No card in Pi Hub has the address $ip." }
      $saved = Invoke-RestMethod "$Hub/api/hosts/$($card.id)/reveal" -Headers $headers -TimeoutSec 20
      $savedBox.ForeColor = $cOk
      $savedBox.Text = "Saved in Pi Hub -- user: $($saved.username)  password: $($saved.password)"
    } catch {
      $savedBox.ForeColor = $cErr
      $savedBox.Text = "Could not retrieve it: $($_.Exception.Message)"
    }
  })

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
    if ($pw2.Text) {
      try {
        $ip = (tailscale ip -4 | Select-Object -First 1)
        if (-not $ip) { throw 'Could not get this PC''s Tailscale address.' }
        $login = Invoke-RestMethod "$Hub/api/login" -Method Post -ContentType 'application/json' -Body (@{ password = $pw2.Text } | ConvertTo-Json) -TimeoutSec 20
        $headers = @{ Authorization = "Bearer $($login.token)" }
        $hosts = Invoke-RestMethod "$Hub/api/hosts" -Headers $headers -TimeoutSec 20
        $card = $hosts | Where-Object { $_.host -eq $ip } | Select-Object -First 1
        if (-not $card) { throw "No card in Pi Hub has the address $ip." }
        $saveBody = @{ id = $card.id; host = $card.host; name = $card.name; os = 'windows'; sshPort = $card.sshPort; vncPort = $card.vncPort; username = $user; authType = 'password'; secret = $newPass } | ConvertTo-Json
        Invoke-RestMethod "$Hub/api/hosts" -Method Post -Headers $headers -ContentType 'application/json' -Body $saveBody -TimeoutSec 20 | Out-Null
        $result.Text = "Done -- changed on this PC, and saved onto '$($card.name)' in Pi Hub."
      } catch {
        $result.ForeColor = $cWarn
        $result.Text = "Windows password changed, but could not save it into Pi Hub: $($_.Exception.Message)"
      }
    }
    $pw1.Clear(); $pw2.Clear()
  })

  $dlg.ShowDialog($form) | Out-Null
}
$btnResetPw.Add_Click({ Show-ResetPassword })

[Windows.Forms.Application]::Run($form)
