# Downloads the per-class talent exports from talentsforever.com into .\data (Windows, no Node needed).
# Data (c) talentsforever.com, CC BY 4.0.
# Usage (from the repo folder):  powershell -ExecutionPolicy Bypass -File tools\fetch-data.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $root 'data'
$classes = 'warrior','paladin','hunter','rogue','priest','shaman','mage','warlock','druid'

foreach ($c in $classes) {
  $url = "https://talentsforever.com/export/$c.json"
  $out = Join-Path $data "$c.json"
  try {
    Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing
    Write-Host "OK  $c" -ForegroundColor Green
  } catch {
    Write-Host "ERR $c : $($_.Exception.Message)" -ForegroundColor Red
  }
}
