<#
.SYNOPSIS
    微信支付密钥一键写入后台配置中心（生产环境）

.DESCRIPTION
    把「商户号 / 证书序列号 / APIv3 密钥 / 商户私钥」写入生产配置中心并热生效。
    调用的是后台真实接口 PUT /v1/admin/config，因此会：
      1) 敏感项 AES-256-GCM 加密入库，接口与页面只回脱敏值
      2) 自动写入「配置修改日志」（操作人 admin），可审计回溯
      3) 保存后立即生效，无需重启服务
    密钥全程不落本地磁盘：本地只读入内存 -> WinRM 加密通道 -> 服务端临时文件 -> 用完即删。

.PARAMETER MchId
    微信支付商户号，8~10 位数字。

.PARAMETER SerialNo
    商户 API 证书序列号，40 位十六进制（大小写不限，脚本自动转大写）。

.PARAMETER ApiV3Key
    APIv3 密钥，32 位字母数字。

.PARAMETER PemPath
    本地 apiclient_key.pem 路径。内容会加密后存入数据库（推荐，服务器无需留文件）。

.PARAMETER PemServerPath
    服务器上已有的 pem 路径，如 C:\qaxqjt-server\certs\apiclient_key.pem。
    与 -PemPath 二选一；两者都给时以 -PemPath 为准。

.PARAMETER AppId
    小程序 AppID，默认 wxfab6c9d9b9839f9e。

.PARAMETER NotifyUrl
    支付回调地址，默认 https://api.qaxqjt.cn/v1/public/self-order/wxpay/notify。

.PARAMETER EnablePay
    同时打开「启用微信支付」总开关。不加此参数则保持关闭（安全默认）。

.PARAMETER DryRun
    只做格式校验并打印将要写入的字段，不连接服务器、不写库。

.EXAMPLE
    .\fill-wxpay-secrets.ps1 -MchId 1900000109 -SerialNo 5157F09EFDC096DE15EBE81A47057A7232F1B8E1 -ApiV3Key 12345678901234567890123456789012 -PemPath D:\apiclient_key.pem -DryRun

.EXAMPLE
    .\fill-wxpay-secrets.ps1 -MchId 1900000109 -SerialNo 5157F09EFDC096DE15EBE81A47057A7232F1B8E1 -ApiV3Key 12345678901234567890123456789012 -PemPath D:\apiclient_key.pem
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$MchId,
    [Parameter(Mandatory = $true)][string]$SerialNo,
    [Parameter(Mandatory = $true)][string]$ApiV3Key,
    [string]$PemPath = '',
    [string]$PemServerPath = '',
    [string]$AppId = 'wxfab6c9d9b9839f9e',
    [string]$NotifyUrl = 'https://api.qaxqjt.cn/v1/public/self-order/wxpay/notify',
    [switch]$EnablePay,
    [switch]$DryRun,
    [string]$ServerIp = '1.14.106.173',
    [string]$HelperPath = 'C:\Users\hp\.cache\so-deploy\pshelpers.ps1'
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$runnerLocal = Join-Path $scriptDir 'fill-wxpay-runner.js'

function Fail($msg) {
    Write-Host "[校验失败] $msg" -ForegroundColor Red
    exit 1
}

# ---------- 1. 格式校验 ----------
$MchId = $MchId.Trim()
if ($MchId -notmatch '^\d{8,10}$') { Fail "商户号应为 8~10 位数字，当前为：$MchId" }

$SerialNo = ($SerialNo -replace '\s', '').ToUpper()
if ($SerialNo -notmatch '^[0-9A-F]{40}$') { Fail "证书序列号应为 40 位十六进制，当前长度 $($SerialNo.Length)" }

if ($ApiV3Key.Length -ne 32) { Fail "APIv3 密钥应为 32 位，当前长度 $($ApiV3Key.Length)" }
if ($ApiV3Key -notmatch '^[A-Za-z0-9]{32}$') { Fail 'APIv3 密钥只能包含字母和数字（微信要求）' }

if ($AppId -notmatch '^wx[0-9a-f]{16}$') { Fail "AppID 格式不正确：$AppId" }
if ($NotifyUrl -notmatch '^https?://') { Fail "回调地址必须以 http:// 或 https:// 开头：$NotifyUrl" }

$pemContent = ''
if ($PemPath) {
    if (-not (Test-Path $PemPath)) { Fail "找不到私钥文件：$PemPath" }
    $pemContent = (Get-Content $PemPath -Raw) -replace "`r`n", "`n"
    $pemContent = $pemContent.Trim()
    if ($pemContent -notmatch 'BEGIN (RSA )?PRIVATE KEY') { Fail '私钥文件内容不是 PEM 格式（缺少 BEGIN PRIVATE KEY 头）' }
    if ($pemContent.Length -gt 19000) { Fail '私钥文件内容过长（超过 19000 字符）' }
}
elseif ($PemServerPath) {
    if ($PemServerPath -notmatch '^[A-Za-z]:\\') { Fail "服务器私钥路径必须是绝对路径：$PemServerPath" }
}
else {
    Fail '必须提供 -PemPath（本地 pem 文件）或 -PemServerPath（服务器路径）之一'
}

if (-not (Test-Path $runnerLocal)) { Fail "缺少执行器文件：$runnerLocal" }

# ---------- 2. 组装写入项 ----------
$items = New-Object System.Collections.ArrayList
[void]$items.Add([pscustomobject]@{ key = 'WXPAY_MCHID'; value = $MchId })
[void]$items.Add([pscustomobject]@{ key = 'WXPAY_APPID'; value = $AppId })
[void]$items.Add([pscustomobject]@{ key = 'WXPAY_SERIAL_NO'; value = $SerialNo })
[void]$items.Add([pscustomobject]@{ key = 'WXPAY_APIV3_KEY'; value = $ApiV3Key })
[void]$items.Add([pscustomobject]@{ key = 'WXPAY_NOTIFY_URL'; value = $NotifyUrl })
if ($pemContent) {
    [void]$items.Add([pscustomobject]@{ key = 'WXPAY_PRIVATE_KEY'; value = $pemContent })
}
else {
    [void]$items.Add([pscustomobject]@{ key = 'WXPAY_PRIVATE_KEY_PATH'; value = $PemServerPath })
}
if ($EnablePay) {
    [void]$items.Add([pscustomobject]@{ key = 'WXPAY_ENABLED'; value = 'true' })
}

$itemsJson = $items | ConvertTo-Json -Depth 5 -Compress

# ---------- 3. 预览 ----------
Write-Host ''
Write-Host '===== 待写入配置 =====' -ForegroundColor Cyan
Write-Host ("商户号      : {0}" -f $MchId)
Write-Host ("AppID       : {0}" -f $AppId)
Write-Host ("证书序列号  : {0}" -f $SerialNo)
Write-Host ("APIv3 密钥  : {0}****{1}（{2} 位）" -f $ApiV3Key.Substring(0, 2), $ApiV3Key.Substring($ApiV3Key.Length - 2), $ApiV3Key.Length)
Write-Host ("回调地址    : {0}" -f $NotifyUrl)
if ($pemContent) {
    Write-Host ("商户私钥    : 本地 PEM 加密入库（{0} 字符，指纹 {1}）" -f $pemContent.Length, (Get-FileHash $PemPath -Algorithm SHA256).Hash.Substring(0, 12))
}
else {
    Write-Host ("商户私钥    : 服务器路径 {0}" -f $PemServerPath)
}
Write-Host ("启用支付    : {0}" -f $(if ($EnablePay) { '是（本次一并打开）' } else { '否（保持关闭）' }))
Write-Host ("目标服务器  : {0}" -f $ServerIp)
Write-Host ''

if ($DryRun) {
    Write-Host '[DryRun] 校验全部通过，未连接服务器、未写库。' -ForegroundColor Yellow
    Write-Host ("[DryRun] payload 字节数：{0}" -f $itemsJson.Length)
    exit 0
}

# ---------- 4. 远程执行 ----------
if (-not (Test-Path $HelperPath)) { Fail "找不到 WinRM 助手脚本：$HelperPath" }
. $HelperPath

$session = $null
try {
    Write-Host '[1/4] 建立 WinRM 会话…' -ForegroundColor Cyan
    $session = New-ProdSession

    Write-Host '[2/4] 上传执行器…' -ForegroundColor Cyan
    Copy-Item $runnerLocal -Destination 'C:\qaxqjt-server\fill-wxpay-runner.js' -ToSession $session -Force

    Write-Host '[3/4] 写入 payload 并执行…' -ForegroundColor Cyan
    Invoke-Command -Session $session -ScriptBlock {
        param($p)
        [System.IO.File]::WriteAllText('C:\qaxqjt-server\cfg-payload.json', $p, (New-Object System.Text.UTF8Encoding($false)))
    } -ArgumentList $itemsJson | Out-Null

    $out = Invoke-Command -Session $session -ScriptBlock {
        & "C:\nodejs\node.exe" "C:\qaxqjt-server\fill-wxpay-runner.js" "C:\qaxqjt-server\cfg-payload.json" 2>&1 | Out-String
    }
    Write-Host ''
    Write-Host '===== 服务端返回 =====' -ForegroundColor Cyan
    Write-Host $out

    if ($out -notmatch 'PUT_STATUS=200') {
        Write-Host '[失败] 接口未返回 200，请检查上面的 PUT_BODY 或 FATAL 信息。' -ForegroundColor Red
        exit 2
    }
}
finally {
    Write-Host '[4/4] 清理服务端临时文件…' -ForegroundColor Cyan
    if ($session) {
        try {
            Invoke-Command -Session $session -ScriptBlock {
                Remove-Item 'C:\qaxqjt-server\fill-wxpay-runner.js' -Force -ErrorAction SilentlyContinue
                Remove-Item 'C:\qaxqjt-server\cfg-payload.json' -Force -ErrorAction SilentlyContinue
            }
        }
        catch { }
        Remove-PSSession $session -ErrorAction SilentlyContinue
    }
}

Write-Host ''
Write-Host '完成：密钥已加密入库并即时生效，配置修改日志已留痕。' -ForegroundColor Green
if (-not $EnablePay) {
    Write-Host '提示：「启用微信支付」仍为关闭状态，确认无误后在后台打开该开关即可切换到微信扫码。' -ForegroundColor Yellow
}
