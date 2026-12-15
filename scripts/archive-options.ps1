# Archive option premium candles locally (Sahi drops expired contracts, so this is the only way premium
# backtests can cover more than the currently listed expiries). Run once per trading day after 15:30 IST.
#
#   powershell -ExecutionPolicy Bypass -File scripts\archive-options.ps1 -Underlyings 736320,10854
#
# Schedule it (example, 16:00 on weekdays):
#   schtasks /Create /TN "FlowTerminal option archive" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 16:00 ^
#     /TR "powershell -ExecutionPolicy Bypass -File \"%CD%\scripts\archive-options.ps1\" -Underlyings 736320,10854"
param(
  [Parameter(Mandatory = $true)][int[]]$Underlyings,   # instrument IDs from the scrip master (e.g. Sensex, Nifty 50)
  [int]$Band = 15,                                      # strikes either side of ATM
  [int]$Expiries = 2                                    # nearest expiries to archive
)
. "$PSScriptRoot\_common.ps1"
Use-Node
# Each run refreshes the scrip master if needed (new contracts appear; expired ones stay in the local table).
foreach ($id in $Underlyings) {
  Invoke-Step "Archive options for #$id (band $Band, $Expiries expiries)" { npm run options:archive --silent -- --underlying $id --band $Band --expiries $Expiries --days 45 }
}
Write-Host "`nOption archive complete." -ForegroundColor Green
