#requires -version 7.0
<#
.SYNOPSIS
    9.12.2 机型三项（机型 / 系统版本 / 微信版本）采集辅助脚本。

.DESCRIPTION
    两种工作方式：
      1. Android 且电脑已装 adb 并连接设备 -> 自动读取品牌型号、系统版本、微信版本；
      2. iOS 或未连接 adb -> 交互式录入（复用 9.12.2 的 A1~A8 / B1~B6 路径提示），
         录入后按 9.12.2 C 节规则做格式校验，防止错填。
    采集完成会生成可直接粘贴到 9.12.2 D 表与 9.6「设备信息」行的片段。

.EXAMPLE
    pwsh -File .\collect-device-info.ps1 -R R2
    pwsh -File .\collect-device-info.ps1 -R R4 -Platform android
    pwsh -File .\collect-device-info.ps1 -R R2 -Model "iPhone 15 Pro" -Os "iOS 17.6.1" -WeChat "8.0.54"
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^R[1-7]$')]
    [string]$R,

    [ValidateSet('auto', 'ios', 'android')]
    [string]$Platform = 'auto',

    [string]$Model,
    [string]$Os,
    [string]$WeChat,

    [string]$OutDir
)

$ErrorActionPreference = 'Stop'

if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot 'output' }

function Find-AdbDevice {
    $adb = Get-Command adb -ErrorAction SilentlyContinue
    if (-not $adb) { return $null }
    $lines = & $adb.Source devices 2>$null | Select-Object -Skip 1 | Where-Object { $_ -match '\tdevice$' }
    $lines = @($lines | Where-Object { $_ })
    if ($lines.Count -ne 1) { return $null }
    return @{ Adb = $adb.Source; Serial = ($lines[0] -split "`t")[0] }
}

function Get-Prop($adb, $serial, $name) {
    try { return ((& $adb -s $serial shell getprop $name 2>$null) -join '').Trim() } catch { return '' }
}

function Assert-Model([string]$v) {
    if (-not $v) { throw '机型不能为空' }
    if ($v -match '^[A-Za-z0-9]{4,6}$') { throw "机型看起来是型号号码（$v），应填市场名，例如 iPhone 15 Pro / Xiaomi 14" }
    if ($v -match '^(iPhone|iPad|HUAWEI|HONOR|Honor|Xiaomi|Redmi|OPPO|vivo|iQOO|realme|Samsung|OnePlus)$') {
        throw "机型只写了品牌（$v），需要补具体型号，例如 'iPhone 15 Pro'、'Xiaomi 14'"
    }
}

function Assert-Os([string]$v) {
    if (-not $v) { throw '系统版本不能为空' }
    if ($v -match '^(?<pure>\d+(\.\d+)+)$') { throw "系统版本缺少平台名（$v），应写成 'iOS 17.6.1' 或 'Android 14'" }
    if ($v -notmatch '^(iOS|iPadOS|Android|HarmonyOS|ColorOS|OriginOS|MIUI|HyperOS)') {
        throw "系统版本需以平台名开头，例如 iOS 17.6.1 / Android 14 / HarmonyOS 4.2（Android 12）"
    }
}

function Assert-WeChat([string]$v) {
    if (-not $v) { throw '微信版本不能为空' }
    if ($v -match '^[vV]') { throw "微信版本不要带 v 前缀（$v），直接写 8.0.54" }
    if ($v -notmatch '^\d+\.\d+\.\d+$') { throw "微信版本格式应为 8.0.54（$v 不符）"; }
    if ($v -match '^1\.0\.\d+$') { throw "看起来误填了小程序体验版版本（$v），这里要填微信客户端版本，如 8.0.54" }
}

function Read-Interactive {
    param([string]$Hint)
    Write-Host $Hint -ForegroundColor Cyan
    return (Read-Host '  直接回车跳过').Trim()
}

# ---------- 自动采集（Android + adb） ----------
$collectMode = '手工录入'
$adbDevice = $null
if ($Platform -in @('auto', 'android')) { $adbDevice = Find-AdbDevice }

if ($Platform -eq 'auto' -and $adbDevice) { $Platform = 'android' }
if ($Platform -eq 'auto') { $Platform = 'ios' }

if ($Platform -eq 'android' -and $adbDevice -and -not ($Model -and $Os -and $WeChat)) {
    $collectMode = "adb 自动采集（设备 $($adbDevice.Serial)）"
    Write-Host "已连接设备 $($adbDevice.Serial)，开始读取..." -ForegroundColor Green

    $brand = Get-Prop $adbDevice.Adb $adbDevice.Serial 'ro.product.brand'
    $market = Get-Prop $adbDevice.Adb $adbDevice.Serial 'ro.product.marketname'
    if (-not $market) { $market = Get-Prop $adbDevice.Adb $adbDevice.Serial 'ro.product.odm.marketname' }
    if (-not $market) { $market = Get-Prop $adbDevice.Adb $adbDevice.Serial 'ro.product.model' }
    $androidRel = Get-Prop $adbDevice.Adb $adbDevice.Serial 'ro.build.version.release'
    $harmony = Get-Prop $adbDevice.Adb $adbDevice.Serial 'hw_sc.build.platform.version'
    if (-not $harmony) { $harmony = Get-Prop $adbDevice.Adb $adbDevice.Serial 'ro.build.version.harmony' }

    if (-not $Model) {
        if ($brand -and $market -and ($market -notmatch [regex]::Escape($brand))) {
            $Model = "$brand $market"
        } else {
            $Model = $market
        }
    }
    if (-not $Os) {
        if ($harmony) {
            $Os = "HarmonyOS $harmony（Android $androidRel）"
        } else {
            $Os = "Android $androidRel"
        }
    }
    if (-not $WeChat) {
        $dump = (& $adbDevice.Adb -s $adbDevice.Serial shell dumpsys package com.tencent.mm 2>$null) -join "`n"
        $m = [regex]::Match($dump, 'versionName=(\d+\.\d+\.\d+)')
        if ($m.Success) {
            $WeChat = $m.Groups[1].Value
        } else {
            Write-Host '未在设备上读到微信版本（com.tencent.mm 未安装或未授权），改为手工录入。' -ForegroundColor Yellow
            $WeChat = Read-Interactive '  手机微信 → 我 → 设置 → 关于微信 → 读「版本 8.0.xx」'
        }
    }
}

# ---------- 交互录入（iOS / 无 adb） ----------
if (-not $Model) {
    if ($Platform -eq 'ios') {
        Write-Host '按 9.12.2 A2~A4：设置 → 通用 → 关于本机' -ForegroundColor Cyan
        Write-Host '  机型取「型号名称」（如 iPhone 15 Pro），不要填型号号码（A3108）' -ForegroundColor Gray
    } else {
        Write-Host '按 9.12.2 B2~B4：设置 → 关于手机 / 我的设备 → 全部参数与信息' -ForegroundColor Cyan
    }
    $Model = Read-Interactive '  机型（例：iPhone 15 Pro / Xiaomi 14 / HUAWEI Mate 60 Pro）'
}
if (-not $Os) {
    $hint = if ($Platform -eq 'ios') { '系统版本（例：iOS 17.6.1）' } else { '系统版本（例：Android 14 / HarmonyOS 4.2（Android 12））' }
    $Os = Read-Interactive "  $hint"
}
if (-not $WeChat) {
    Write-Host '按 9.12.2 A6~A8 / B5~B6：微信 → 我 → 设置 → 关于微信' -ForegroundColor Cyan
    $WeChat = Read-Interactive '  微信版本（例：8.0.54）'
}

Assert-Model $Model
Assert-Os $Os
Assert-WeChat $WeChat

# ---------- 生成回填片段 ----------
$screen = '待定（灵动岛/刘海/挖孔/无）'
$now = Get-Date -Format 'yyyy-MM-dd HH:mm'
$content = @(
    "# $R 设备信息采集结果（$now）"
    ''
    "采集方式：$collectMode"
    ''
    '## 9.12.2 D 表（粘贴一行）'
    ''
    '| 设备编号 | 机型 | 系统版本 | 微信版本 | 屏幕形态 | 取证 |'
    '| --- | --- | --- | --- | --- | --- |'
    "| $R | $Model | $Os | $WeChat | $screen | ${R}-about-phone.png、${R}-wechat-version.png |"
    ''
    '## 9.6 设备信息行（三段式，` / ` 分隔）'
    ''
    '- 设备信息：' + "$Model / $Os / 微信 $WeChat"
    ''
    '## 下一步'
    ''
    "1. 截图 ${R}-about-phone.png（关于本机 / 关于手机页）"
    "2. 截图 ${R}-wechat-version.png（关于微信页）"
    "3. 按 9.12.3 执行 TC-TB-01~10，产物命名 ${R}-TC-TB-{xx}-{场景}.png，录屏 ${R}-TC-TB-{xx}-*.mp4"
    '4. 执行 check-tb-evidence.ps1 校验命名与覆盖'
    '5. 回填 9.6：结果列改「通过」，证据列填文件名；TC-TB-09 无角标记 N/A'
)

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$file = Join-Path $OutDir "$R-device-info.md"
$content | Set-Content -LiteralPath $file -Encoding utf8

Write-Host ''
Write-Host '采集结果：' -ForegroundColor Green
Write-Host "  机型        $Model"
Write-Host "  系统版本    $Os"
Write-Host "  微信版本    $WeChat"
Write-Host "  已写入      $file" -ForegroundColor Green
Write-Host ''
Write-Host '提醒：屏幕形态需人工判定（灵动岛/刘海/挖孔/无），并同步第二节设备矩阵。' -ForegroundColor Yellow
