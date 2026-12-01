param(
  [string]$Model = "D:\WORK\STTP2B APP\3D Model\STP-STT2B-CPY_20261130.nwd",
  [string]$OutDir = "D:\WORK\STTP2B APP\3D Model\export"
)
$ErrorActionPreference = 'Stop'
$nw = "C:\Program Files\Autodesk\Navisworks Manage 2023"
$pluginDir = Join-Path $env:APPDATA "Autodesk\Navisworks Manage 2023\Plugins\STTExport.PHNG"
New-Item -ItemType Directory -Force $pluginDir | Out-Null
Copy-Item "$PSScriptRoot\exporter\STTExport.PHNG.dll" $pluginDir -Force

[Reflection.Assembly]::LoadFrom("$nw\Autodesk.Navisworks.Automation.dll") | Out-Null
$t0 = Get-Date
"$(Get-Date -f HH:mm:ss) starting Navisworks"
$app = New-Object Autodesk.Navisworks.Api.Automation.NavisworksApplication
try {
  $app.DisableProgress()
  "$(Get-Date -f HH:mm:ss) opening $Model"
  $app.OpenFile($Model, [string[]]@())
  "$(Get-Date -f HH:mm:ss) opened, exporting to $OutDir"
  $rc = $app.ExecuteAddInPlugin("STTExport.PHNG", [string[]]@($OutDir))
  "$(Get-Date -f HH:mm:ss) plugin returned $rc"
} finally {
  $app.Dispose()
  "elapsed $([int]((Get-Date) - $t0).TotalMinutes) min"
}
