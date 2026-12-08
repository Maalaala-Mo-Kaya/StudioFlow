# Puts a backup back: an automatic one (pb_data\backups\*.zip) or a backup.bat copy (backups\backup_*).
# Nothing is deleted: the current pb_data is moved to backups\pre_restore_<time> first.
param([string]$Root = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'

function Stop-Here($message) { Write-Host "[ERROR] $message"; exit 1 }

if (Get-Process pocketbase -ErrorAction SilentlyContinue) {
    Stop-Here 'The StudioFlow server is running. Close it first, then run this again.'
}

$data = Join-Path $Root 'pb_data'
$choices = @()
$zips = Join-Path $data 'backups'
if (Test-Path $zips) { $choices += @(Get-ChildItem $zips -Filter *.zip -File) }
$copies = Join-Path $Root 'backups'
if (Test-Path $copies) {
    $choices += @(Get-ChildItem $copies -Directory -Filter 'backup_*' | Where-Object { Test-Path (Join-Path $_.FullName 'pb_data') })
}
$choices = @($choices | Sort-Object LastWriteTime -Descending)
if (-not $choices.Count) { Stop-Here 'No backups found.' }

Write-Host 'Backups, newest first:'
for ($i = 0; $i -lt $choices.Count; $i++) {
    Write-Host ('  [{0}] {1:yyyy-MM-dd HH:mm}  {2}' -f ($i + 1), $choices[$i].LastWriteTime, $choices[$i].Name)
}
$choice = Read-Host "Number to restore (1-$($choices.Count), or q to quit)"
if ($choice -notmatch '^\d+$' -or [int]$choice -lt 1 -or [int]$choice -gt $choices.Count) { Write-Host 'Nothing was changed.'; exit 0 }
$picked = $choices[[int]$choice - 1]
Write-Host "Everything saved after this backup ($($picked.Name)) will no longer be in StudioFlow."
if ((Read-Host 'Type RESTORE to confirm') -cne 'RESTORE') { Write-Host 'Nothing was changed.'; exit 0 }

# Unpack beside pb_data first, so a damaged backup changes nothing.
$staging = Join-Path $Root ('pb_data_restoring_' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
if ($picked.PSIsContainer) {
    Copy-Item (Join-Path $picked.FullName 'pb_data') $staging -Recurse
} else {
    # Windows' tar, not Expand-Archive: uploaded photo paths in a backup can be longer than that allows.
    New-Item -ItemType Directory $staging | Out-Null
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    & $tar -xf $picked.FullName -C $staging
    if ($LASTEXITCODE -ne 0) { Stop-Here "This backup could not be unpacked. Nothing was changed. See $staging." }
}
if (-not (Test-Path (Join-Path $staging 'data.db'))) { Stop-Here "This backup has no database. Nothing was changed. See $staging." }

New-Item -ItemType Directory -Force $copies | Out-Null
$safety = Join-Path $copies ('pre_restore_' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
if (Test-Path $data) { Move-Item $data $safety }
Move-Item $staging $data
# The automatic backups stay listed after a restore.
$kept = Join-Path $safety 'backups'
if (Test-Path $kept) {
    $target = Join-Path $data 'backups'
    New-Item -ItemType Directory -Force $target | Out-Null
    Get-ChildItem $kept -File | Where-Object { -not (Test-Path (Join-Path $target $_.Name)) } | Copy-Item -Destination $target
}
Write-Host "[SUCCESS] Restored $($picked.Name). The data from before is in $safety."
Write-Host 'Start the server again with run.bat.'
