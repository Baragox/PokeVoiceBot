param([switch]$SkipDownload)
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath (Join-Path $PSScriptRoot "..")

if (-not (Test-Path .venv/Scripts/python.exe)) {
    py -3.12 -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw "Install 64-bit Python 3.12 with the py launcher." }
}

.venv/Scripts/python.exe -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw "Python dependency installation failed." }
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw "npm ci failed. Use Node.js 24 or newer." }

if (-not $SkipDownload) {
    .venv/Scripts/python.exe scripts/fetch-runtime.py
    if ($LASTEXITCODE -ne 0) { throw "Runtime asset installation failed." }
}

New-Item -ItemType Directory -Path roms -Force | Out-Null
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
Write-Host "Add your GBA cartridge dump to roms and edit .env."
