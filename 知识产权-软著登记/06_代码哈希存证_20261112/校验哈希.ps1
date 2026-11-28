<#
  校验代码哈希存证包（自包含，无需外部依赖）
  用法：pwsh -NoProfile -File .\校验哈希.ps1
        可选 -Root <项目根目录>，默认取本脚本上两级目录
#>
param([string]$Root = '')

$ErrorActionPreference = 'Stop'
$Here = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Root)) {
  $Root = (Resolve-Path (Join-Path $Here '..\..')).Path
}

$CsvPath = Join-Path $Here '代码哈希清单.csv'
$RootFile = Join-Path $Here '根哈希.txt'
if (-not (Test-Path $CsvPath)) { Write-Host "FAIL 缺少 代码哈希清单.csv"; exit 2 }
if (-not (Test-Path $RootFile)) { Write-Host "FAIL 缺少 根哈希.txt"; exit 2 }

$rows = Import-Csv -Path $CsvPath -Encoding UTF8
$ok = 0; $bad = @(); $missing = @()

foreach ($r in $rows) {
  $rel = $r.'文件路径'
  $abs = Join-Path $Root ($rel -replace '/', '\')
  if (-not (Test-Path $abs)) { $missing += $rel; continue }
  $h = (Get-FileHash -Path $abs -Algorithm SHA256).Hash.ToUpper()
  if ($h -eq $r.'SHA-256'.ToUpper()) { $ok++ } else { $bad += "$rel  期望=$($r.'SHA-256')  实际=$h" }
}

# 根哈希复算：按路径 Ordinal 升序，'路径|哈希' 以 LF 连接（末行无换行）
$map = @{}
foreach ($r in $rows) { $map[$r.'文件路径'] = $r.'SHA-256'.ToUpper() }
[string[]]$paths = @($rows | ForEach-Object { $_.'文件路径' })
[Array]::Sort($paths, [System.StringComparer]::Ordinal)
$manifest = ($paths | ForEach-Object { "$_|$($map[$_])" }) -join "`n"
$sha = [System.Security.Cryptography.SHA256]::Create()
$computed = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($manifest))) -replace '-', '').ToUpper()
$sha.Dispose()
$expected = (Get-Content -Path $RootFile -Encoding UTF8 -TotalCount 1).Trim().ToUpper()

Write-Host ("文件校验：OK=$ok  不一致=$($bad.Count)  缺失=$($missing.Count)  总计=$($rows.Count)")
foreach ($b in $bad) { Write-Host "  BAD $b" }
foreach ($m in $missing) { Write-Host "  MISSING $m" }
Write-Host ("根哈希期望：" + $expected)
Write-Host ("根哈希实算：" + $computed)

if ($bad.Count -eq 0 -and $missing.Count -eq 0 -and $computed -eq $expected) {
  Write-Host ("VERIFY_OK files=" + $rows.Count + " root=" + $computed)
  exit 0
} else {
  Write-Host "VERIFY_FAILED"
  exit 1
}
