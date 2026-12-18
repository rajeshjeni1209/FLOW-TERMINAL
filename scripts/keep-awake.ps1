# Stops Windows from sleeping while the laptop is on the CHARGER, so the auto PAPER engine keeps running in market
# hours (on 2026-12-17 the laptop slept at 12:05 and the engine stopped). Battery settings are not changed.
#
#   powershell -ExecutionPolicy Bypass -File scripts\keep-awake.ps1          # on charger: never sleep / hibernate, lid close does nothing
#   powershell -ExecutionPolicy Bypass -File scripts\keep-awake.ps1 -Undo    # back to Windows defaults (sleep 30 min, lid = sleep)
#
# Run it yourself; it changes the current Windows power plan.
param([switch]$Undo)
$ErrorActionPreference = 'Stop'
function Set-Power([string[]]$PowerArgs) { & powercfg @PowerArgs; if ($LASTEXITCODE -ne 0) { throw "powercfg $($PowerArgs -join ' ') failed." } }

if ($Undo) {
  Set-Power @('/change', 'standby-timeout-ac', '30')
  Set-Power @('/change', 'hibernate-timeout-ac', '0')
  Set-Power @('/setacvalueindex', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION', '1')
  Write-Host 'Restored: on charger, sleep after 30 min; closing the lid sleeps.' -ForegroundColor Yellow
} else {
  Set-Power @('/change', 'standby-timeout-ac', '0')
  Set-Power @('/change', 'hibernate-timeout-ac', '0')
  Set-Power @('/setacvalueindex', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION', '0')
  Write-Host 'On charger: the laptop no longer sleeps or hibernates, and closing the lid does nothing.' -ForegroundColor Green
  Write-Host 'The screen can still turn off - that is fine. Keep the charger in during market hours.' -ForegroundColor DarkGray
}
Set-Power @('/setactive', 'SCHEME_CURRENT')
