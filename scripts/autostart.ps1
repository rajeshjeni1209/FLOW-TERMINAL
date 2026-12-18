# Windows Task Scheduler entries so FLOW TERMINAL runs without you starting it each day.
#
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1                          # start the app when you log in
#   ... -Archive 736320,10854                                                                # + archive option premiums on weekdays at 16:00
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Remove                  # remove both tasks
#
# The app opens in its own PowerShell window (close the window to stop it). Instrument IDs come from the scrip master
# (search in the app; e.g. Sensex 736320, Nifty 50 10854 on Sahi).
param([int[]]$Archive = @(), [switch]$Remove)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$startTask = 'FlowTerminal start'
$archiveTask = 'FlowTerminal option archive'

if ($Remove) {
  foreach ($t in $startTask, $archiveTask) { Unregister-ScheduledTask -TaskName $t -Confirm:$false -ErrorAction SilentlyContinue }
  Write-Host 'Removed the FlowTerminal scheduled tasks.' -ForegroundColor Yellow
  return
}

$user = "$env:USERDOMAIN\$env:USERNAME"
$start = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $repo `
  -Argument "-NoExit -ExecutionPolicy Bypass -File `"$repo\scripts\start.ps1`""
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $startTask -Action $start -Trigger $atLogon -Settings $settings -User $user -Force | Out-Null
Write-Host "Registered '$startTask': the app starts when $user logs in." -ForegroundColor Green

if ($Archive.Count) {
  $ids = $Archive -join ','
  $arch = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $repo `
    -Argument "-ExecutionPolicy Bypass -File `"$repo\scripts\archive-options.ps1`" -Underlyings $ids"
  $weekdays = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At '16:00'
  Register-ScheduledTask -TaskName $archiveTask -Action $arch -Trigger $weekdays -Settings $settings -User $user -Force | Out-Null
  Write-Host "Registered '$archiveTask': weekdays 16:00 for $ids." -ForegroundColor Green
}
