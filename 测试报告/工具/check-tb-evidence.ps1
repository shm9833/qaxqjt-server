#requires -version 7.0
<#
.SYNOPSIS
    校验 9.12.4 取证命名与 TC-TB-01~10 覆盖情况。

.DESCRIPTION
    扫描 测试报告/截图 目录，按第七节命名规范 R{n}-TC-TB-{xx}-{场景}.{png|mp4}
    统计每个用例的证据数，与最小取证要求比对，输出「缺哪条、缺什么类型」以及
    可粘贴到 9.6 的证据列片段。

    注意：DEVTOOLS- 前缀为模拟器产物，按 9.13 第 4 条不得计入真机证据，
    本脚本只做提示，不计入覆盖。

.EXAMPLE
    pwsh -File .\check-tb-evidence.ps1
    pwsh -File .\check-tb-evidence.ps1 -R R2
    pwsh -File .\check-tb-evidence.ps1 -ShotDir .\截图 -Strict
#>
[CmdletBinding()]
param(
    [string]$ShotDir,
    [ValidatePattern('^R[1-7]$')]
    [string]$R,
    [string]$OutFile,
    [switch]$Strict
)

$ErrorActionPreference = 'Stop'

if (-not $ShotDir) { $ShotDir = Join-Path $PSScriptRoot '..\截图' }
$ShotDir = (Resolve-Path -LiteralPath $ShotDir).Path

# 9.12.3 最小取证要求：P1 = 至少 1 张截图；V1 = 至少 1 段录屏
$requirements = @{
    '01' = @{ Shot = 1; Video = 0; Note = '默认首页高亮 + 4 项完整' }
    '02' = @{ Shot = 2; Video = 1; Note = '四项逐一切换' }
    '03' = @{ Shot = 2; Video = 0; Note = '返回后高亮同步' }
    '04' = @{ Shot = 3; Video = 0; Note = '三个快捷入口各 1 张' }
    '05' = @{ Shot = 0; Video = 1; Note = '连点 5 次 + 交替 10 次' }
    '06' = @{ Shot = 0; Video = 1; Note = '下拉刷新过程切页' }
    '07' = @{ Shot = 1; Video = 0; Note = '列表底部不被 tabBar 遮挡' }
    '08' = @{ Shot = 2; Video = 0; Note = '弹层展开 + 关闭后可操作' }
    '09' = @{ Shot = 0; Video = 0; Note = '无角标记 N/A，可不取证' }
    '10' = @{ Shot = 0; Video = 1; Note = '10 层栈进入与逐层返回' }
}

$files = Get-ChildItem -LiteralPath $ShotDir -File | Where-Object { $_.Extension -match '^\.(png|jpg|jpeg|mp4|mov)$' }
$real = $files | Where-Object { $_.Name -match '^R[1-7]-TC-TB-' }
$mock = $files | Where-Object { $_.Name -like 'DEVTOOLS-*' }

if ($R) { $real = $real | Where-Object { $_.Name -like "$R-*" } }

$rows = @()
$missing = @()
foreach ($case in ($requirements.Keys | Sort-Object)) {
    $hit = @($real | Where-Object { $_.Name -match "^R[1-7]-TC-TB-$case-" })
    $shots = @($hit | Where-Object { $_.Extension -match '^\.(png|jpg|jpeg)$' })
    $videos = @($hit | Where-Object { $_.Extension -match '^\.(mp4|mov)$' })
    $need = $requirements[$case]

    $short = @()
    if ($shots.Count -lt $need.Shot) { $short += "截图 $($shots.Count)/$($need.Shot)" }
    if ($videos.Count -lt $need.Video) { $short += "录屏 $($videos.Count)/$($need.Video)" }

    $status = if ($case -eq '09' -and $hit.Count -eq 0) { 'N/A（无角标）' }
              elseif ($short.Count -eq 0) { '齐' }
              elseif ($hit.Count -eq 0) { '缺' }
              else { '不足' }

    if ($status -in @('缺', '不足')) { $missing += "TC-TB-$case（$($short -join '，')）" }

    $rows += [pscustomobject]@{
        用例   = "TC-TB-$case"
        状态   = $status
        截图   = $shots.Count
        录屏   = $videos.Count
        证据   = if ($hit.Count) { ($hit.Name | Sort-Object) -join '<br>' } else { '—' }
        要求   = $need.Note
    }
}

Write-Host "截图目录：$ShotDir" -ForegroundColor Cyan
Write-Host ("真机证据 {0} 个；DEVTOOLS- 模拟器产物 {1} 个（按 9.13 第 4 条不计入）" -f $real.Count, $mock.Count)
Write-Host ''
$rows | Format-Table -AutoSize -Wrap

if ($missing.Count) {
    Write-Host '未达标：' -ForegroundColor Yellow
    $missing | ForEach-Object { Write-Host "  - $_" }
} else {
    Write-Host 'TC-TB-01~10 取证齐备（TC-TB-09 按 N/A 处理）。' -ForegroundColor Green
}

$stray = @($files | Where-Object {
        $_.Name -match 'TC-TB-' -and
        $_.Name -notmatch '^R[1-7]-TC-TB-\d{2}-' -and
        $_.Name -notlike 'DEVTOOLS-*'
    })
if ($stray.Count) {
    Write-Host ''
    Write-Host '命名不规范（不计入覆盖）：' -ForegroundColor Yellow
    $stray | ForEach-Object { Write-Host "  - $($_.Name)" }
}

# 可粘贴到 9.6 的证据列片段
$paste = @('| 用例 | 证据（文件名） | 结果 |', '| --- | --- | --- |')
foreach ($row in ($rows | Where-Object { $_.状态 -ne '缺' })) {
    $ev = if ($row.证据 -eq '—') { 'N/A（无角标实现）' } else { $row.证据 -replace '<br>', '、' }
    $res = if ($row.状态 -eq 'N/A（无角标）') { 'N/A' } else { '通过' }
    $paste += "| $($row.用例) | $ev | $res |"
}

if ($OutFile) {
    $paste | Set-Content -LiteralPath $OutFile -Encoding utf8
    Write-Host ''
    Write-Host "回填片段已写入 $OutFile" -ForegroundColor Green
} else {
    Write-Host ''
    Write-Host '可粘贴到 9.6 的证据片段：' -ForegroundColor Cyan
    $paste | ForEach-Object { Write-Host $_ }
}

if ($Strict -and $missing.Count) { exit 1 }
