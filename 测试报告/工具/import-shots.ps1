#requires -version 7.0
<#
.SYNOPSIS
    把手机导出的截图/录屏批量改名并归档到 测试报告/截图（9.12.4 命名规范）。

.DESCRIPTION
    两步走，避免误改名：
      第一步（生成映射）：按拍摄时间排序源文件，自动填好建议新文件名，产出 mapping-R{n}.csv；
      第二步（应用映射）：你用 Excel/记事本检查或调整 CSV 后，再按 CSV 复制并改名。

    默认只复制不移动源文件；-DryRun 只打印不落盘。

.EXAMPLE
    # 1. 生成映射表（R2 全量 01~10）
    pwsh -File .\import-shots.ps1 -Source "D:\手机导出" -R R2

    # 2. 检查 mapping-R2.csv，改完新文件名后应用
    pwsh -File .\import-shots.ps1 -Apply .\output\mapping-R2.csv

    # 抽测设备（只跑 01/02/03/07/08）
    pwsh -File .\import-shots.ps1 -Source "D:\手机导出" -R R1 -Scope sample
#>
[CmdletBinding()]
param(
    [string]$Source,
    [ValidatePattern('^R[1-7]$')]
    [string]$R,
    [ValidateSet('full', 'sample')]
    [string]$Scope = 'full',
    [string]$WorkDir,
    [string]$ShotDir,
    [string]$Apply,
    [switch]$Move,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

if (-not $WorkDir) { $WorkDir = Join-Path $PSScriptRoot 'output' }
if (-not $ShotDir) { $ShotDir = Join-Path $PSScriptRoot '..\截图' }

# 9.12.3 / 9.12.5 规定的产物清单（顺序即建议拍摄顺序）
$fullSlate = @(
    'TC-TB-01-home-default.png'
    'TC-TB-02-plays-active.png'
    'TC-TB-02-mine-active.png'
    'TC-TB-02-tab-switch.mp4'
    'TC-TB-03-back-home.png'
    'TC-TB-03-orders-active.png'
    'TC-TB-04-quick-today.png'
    'TC-TB-04-quick-all.png'
    'TC-TB-04-quick-orders.png'
    'TC-TB-05-rapid-tap.mp4'
    'TC-TB-06-refresh-switch.mp4'
    'TC-TB-07-list-bottom.png'
    'TC-TB-08-sheet-open.png'
    'TC-TB-08-sheet-closed.png'
    'TC-TB-10-stack.mp4'
)
$sampleSlate = @(
    'TC-TB-01-home-default.png'
    'TC-TB-02-plays-active.png'
    'TC-TB-02-mine-active.png'
    'TC-TB-02-tab-switch.mp4'
    'TC-TB-03-back-home.png'
    'TC-TB-03-orders-active.png'
    'TC-TB-07-list-bottom.png'
    'TC-TB-08-sheet-open.png'
    'TC-TB-08-sheet-closed.png'
)

# ---------- 应用模式 ----------
if ($Apply) {
    if (-not (Test-Path -LiteralPath $Apply)) { throw "找不到映射表：$Apply" }
    $rows = Import-Csv -LiteralPath $Apply
    if (-not (Test-Path -LiteralPath $ShotDir)) { New-Item -ItemType Directory -Force -Path $ShotDir | Out-Null }
    $dest = (Resolve-Path -LiteralPath $ShotDir).Path
    $done = 0
    $problems = @()

    foreach ($row in $rows) {
        $old = $row.'原文件'
        $new = $row.'新文件名'
        if (-not $old -or -not $new) { continue }

        $srcPath = if ([System.IO.Path]::IsPathRooted($old)) { $old }
                   elseif ($row.'源目录') { Join-Path $row.'源目录' $old }
                   else { Join-Path (Split-Path -Parent $Apply) $old }
        if (-not (Test-Path -LiteralPath $srcPath)) {
            $problems += "源文件不存在：$old"
            continue
        }
        if ($new -notmatch '^R[1-7]-TC-TB-\d{2}-[A-Za-z0-9\-]+\.(png|jpg|jpeg|mp4|mov)$') {
            $problems += "新文件名不符合规范：$new"
            continue
        }
        $oldExt = [System.IO.Path]::GetExtension($old).ToLower()
        $newExt = [System.IO.Path]::GetExtension($new).ToLower()
        if ($oldExt -ne $newExt) {
            Write-Host ("  ! 扩展名不一致：{0} -> {1}（核对顺序是否错位）" -f $old, $new) -ForegroundColor Yellow
        }

        $target = Join-Path $dest $new
        if (Test-Path -LiteralPath $target) {
            $problems += "目标已存在，跳过：$new"
            continue
        }

        if ($DryRun) {
            Write-Host ("[DRY] {0} -> {1}" -f $old, $new)
            $done++
            continue
        }
        if ($Move) { Move-Item -LiteralPath $srcPath -Destination $target } else { Copy-Item -LiteralPath $srcPath -Destination $target }
        Write-Host ("[OK ] {0} -> {1}" -f $old, $new) -ForegroundColor Green
        $done++
    }

    Write-Host ''
    Write-Host ("已处理 {0} 个文件，目标目录 {1}" -f $done, $dest) -ForegroundColor Cyan
    if ($problems.Count) {
        Write-Host '需要人工处理：' -ForegroundColor Yellow
        $problems | ForEach-Object { Write-Host "  - $_" }
    }
    return
}

# ---------- 生成映射模式 ----------
if (-not $Source) { throw '请用 -Source 指定手机导出目录，或用 -Apply 指定映射表' }
if (-not (Test-Path -LiteralPath $Source)) { throw "找不到源目录：$Source" }
if (-not $R) { throw '生成映射时必须指定 -R（R1~R7）' }

$slate = @($(if ($Scope -eq 'sample') { $sampleSlate } else { $fullSlate }) | ForEach-Object { "$R-$_" })

$files = Get-ChildItem -LiteralPath $Source -File |
    Where-Object { $_.Extension -match '^\.(png|jpg|jpeg|mp4|mov)$' } |
    Sort-Object LastWriteTime, Name

if (-not $files) { throw "源目录没有可识别的截图/录屏：$Source" }
if ($files.Count -ne $slate.Count) {
    Write-Host ("注意：源目录 {0} 个文件，规范要求 {1} 个（{2} 范围）。多出的留空、缺的补空行。" -f $files.Count, $slate.Count, $Scope) -ForegroundColor Yellow
}

$rowsOut = @()
$srcRoot = (Resolve-Path -LiteralPath $Source).Path
for ($i = 0; $i -lt [Math]::Max($files.Count, $slate.Count); $i++) {
    $f = if ($i -lt $files.Count) { $files[$i] } else { $null }
    $rowsOut += [pscustomobject]@{
        '序号'     = $i + 1
        '原文件'   = if ($f) { $f.Name } else { '' }
        '源目录'   = if ($f) { $srcRoot } else { '' }
        '拍摄时间' = if ($f) { $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss') } else { '' }
        '新文件名' = if ($i -lt $slate.Count) { $slate[$i] } else { '' }
        '备注'     = if ($f -and $i -lt $slate.Count) { '' } elseif ($f) { '多余文件，若需保留请自行命名' } else { '缺此产物' }
    }
}

New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
$csv = Join-Path $WorkDir "mapping-$R.csv"
$rowsOut | Export-Csv -LiteralPath $csv -NoTypeInformation -Encoding utf8

Write-Host "映射表已生成：$csv" -ForegroundColor Green
Write-Host '请核对「新文件名」列（顺序按拍摄时间，可能因先录屏后截图而错位），确认后执行：' -ForegroundColor Cyan
Write-Host "  pwsh -File .\import-shots.ps1 -Apply `"$csv`"" -ForegroundColor Gray
Write-Host ''
$rowsOut | Format-Table -AutoSize
