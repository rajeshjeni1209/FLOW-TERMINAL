# Build, type-check and test the whole workspace. Exits non-zero on the first failure.
. "$PSScriptRoot\_common.ps1"
Use-Node
Invoke-Step 'Build' { npm run build }
Invoke-Step 'Type-check' { npm run lint }
Invoke-Step 'Tests' { npm run test }
Write-Host "`nAll checks passed." -ForegroundColor Green
