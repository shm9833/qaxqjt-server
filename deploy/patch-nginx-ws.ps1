<#
.SYNOPSIS
    秦安县秦剧团云端预约系统：为生产 Nginx 补丁式修复 WebSocket 配置（Windows Server）

.DESCRIPTION
    自动完成以下动作（幂等，可重复执行）：
      1. 备份 C:\nginx\conf\nginx.conf
      2. 定位 server_name 含 api.qaxqjt.cn 且 listen 443 的 server 块
      3. 若缺少 location /ws → 在块内追加；若已有但上游/升级头不正确 → 整块替换
      4. 先对「候选配置」执行 nginx -t，通过后才落地，避免把线上配置写坏
      5. 平滑 reload；reload 失败自动回滚备份
      6. 结束后做一次 wss 握手验证（可用 -SkipVerify 跳过）

    退出码：0 = 已修复/无需修改；1 = 执行失败（已回滚）；2 = 前置条件不满足（未改动）

.PARAMETER NginxHome
    nginx 安装目录，默认 C:\nginx

.PARAMETER NginxConf
    配置文件路径，默认 <NginxHome>\conf\nginx.conf

.PARAMETER ApiHost
    API 域名，默认 api.qaxqjt.cn

.PARAMETER WsPort
    WebSocket 网关端口，默认 3002

.PARAMETER DryRun
    只计算补丁并输出计划，不写文件、不执行 nginx（可配合 -PreviewPath 导出候选配置）

.PARAMETER PreviewPath
    仅 DryRun 时有效：把补丁后的完整配置写到该路径，便于人工比对

.PARAMETER SkipVerify
    修复后跳过 wss 握手验证

.EXAMPLE
    # 1) 先演练，确认补丁内容
    powershell -ExecutionPolicy Bypass -File C:\qaxqjt\patch-nginx-ws.ps1 -DryRun

.EXAMPLE
    # 2) 正式执行（管理员身份）
    powershell -ExecutionPolicy Bypass -File C:\qaxqjt\patch-nginx-ws.ps1

.EXAMPLE
    # 3) WinRM 远程执行
    Invoke-Command -ComputerName 1.14.106.173 -Credential (Get-Credential) `
        -FilePath .\deploy\patch-nginx-ws.ps1
#>
[CmdletBinding()]
param(
    [string]$NginxHome = 'C:\nginx',
    [string]$NginxConf = '',
    [string]$ApiHost = 'api.qaxqjt.cn',
    [int]$WsPort = 3002,
    [switch]$DryRun,
    [string]$PreviewPath = '',
    [switch]$SkipVerify
)

$ErrorActionPreference = 'Stop'
if (-not $NginxConf) { $NginxConf = Join-Path $NginxHome 'conf\nginx.conf' }
$nginxExe = Join-Path $NginxHome 'nginx.exe'

function Write-Step { param([string]$Text) Write-Host "[patch-ws] $Text" -ForegroundColor Cyan }
function Write-Ok { param([string]$Text) Write-Host "[patch-ws] $Text" -ForegroundColor Green }
function Write-Warn2 { param([string]$Text) Write-Host "[patch-ws] $Text" -ForegroundColor Yellow }
function Write-Err2 { param([string]$Text) Write-Host "[patch-ws] $Text" -ForegroundColor Red }

# ---------------------------------------------------------------------------
# 配置解析
# ---------------------------------------------------------------------------
function Get-ServerBlocks {
    param([string]$Text)
    $blocks = @()
    $index = 0
    $len = $Text.Length
    while ($index -lt $len) {
        $start = $Text.IndexOf('server', $index, [System.StringComparison]::OrdinalIgnoreCase)
        if ($start -lt 0) { break }
        $m = [regex]::Match($Text.Substring($start), '^server\s*\{')
        if (-not $m.Success) { $index = $start + 6; continue }
        $open = $start + $m.Length - 1
        $depth = 0
        $i = $open
        while ($i -lt $len) {
            $ch = $Text[$i]
            if ($ch -eq '{') { $depth++ }
            elseif ($ch -eq '}') {
                $depth--
                if ($depth -eq 0) { break }
            }
            $i++
        }
        if ($i -lt $len) {
            $blocks += [pscustomobject]@{ Start = $start; Length = ($i - $start + 1); Text = $Text.Substring($start, $i - $start + 1) }
        }
        $index = $i + 1
    }
    return $blocks
}

function Get-ServerName {
    param([string]$Block)
    $m = [regex]::Match($Block, 'server_name\s+([^;]+);')
    if ($m.Success) { return $m.Groups[1].Value.Trim() }
    return ''
}

function Get-LocationSpan {
    param([string]$Text, [string]$Path)
    $escaped = [regex]::Escape($Path)
    $m = [regex]::Match($Text, "location\s+[^{]*?$escaped\s*\{")
    if (-not $m.Success) { return $null }
    $open = $m.Index + $m.Length - 1
    $depth = 0
    $i = $open
    while ($i -lt $Text.Length) {
        $ch = $Text[$i]
        if ($ch -eq '{') { $depth++ }
        elseif ($ch -eq '}') {
            $depth--
            if ($depth -eq 0) { break }
        }
        $i++
    }
    if ($i -ge $Text.Length) { return $null }
    return [pscustomobject]@{ Start = $m.Index; Length = ($i - $m.Index + 1) }
}

function Test-WsBlockHealthy {
    param([string]$Block, [int]$Port)
    if (-not $Block) { return $false }
    $okPass = $Block -match ('proxy_pass\s+http://(?:127\.0\.0\.1|localhost):' + $Port + '\s*;')
    $okHttp = $Block -match 'proxy_http_version\s+1\.1\s*;'
    $okUp = $Block -match 'proxy_set_header\s+Upgrade\s+\$http_upgrade\s*;'
    $okConn = $Block -match 'proxy_set_header\s+Connection\s+["'']?upgrade["'']?\s*;'
    return ($okPass -and $okHttp -and $okUp -and $okConn)
}

# ---------------------------------------------------------------------------
# 0. 前置检查
# ---------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath $NginxConf)) {
    Write-Err2 "配置文件不存在：$NginxConf"
    exit 2
}

$bytes = [System.IO.File]::ReadAllBytes($NginxConf)
$hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
$bodyBytes = if ($hasBom) { $bytes[3..($bytes.Length - 1)] } else { $bytes }
try {
    $strictUtf8 = New-Object System.Text.UTF8Encoding($false, $true)
    $text = $strictUtf8.GetString($bodyBytes)
} catch {
    Write-Err2 '配置文件不是合法 UTF-8，为避免损坏中文注释，已中止。请手动修改。'
    exit 2
}
if ($text.Length -gt 0 -and $text[0] -eq [char]0xFEFF) { $text = $text.Substring(1) }

$nl = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }

# ---------------------------------------------------------------------------
# 1. 定位 api 443 server 块
# ---------------------------------------------------------------------------
$blocks = @(Get-ServerBlocks $text)
$apiCandidates = @()
foreach ($b in $blocks) {
    if ((Get-ServerName $b.Text) -match [regex]::Escape($ApiHost)) { $apiCandidates += $b }
}
if ($apiCandidates.Count -eq 0) {
    $names = @($blocks | ForEach-Object { Get-ServerName $_.Text } | Where-Object { $_ })
    Write-Err2 "未找到 server_name 含 $ApiHost 的 server 块（现有：$($names -join ', ')）。未做任何修改。"
    exit 2
}
$apiBlock = @($apiCandidates | Where-Object { $_.Text -match 'listen\s+[^;]*443' }) | Select-Object -First 1
if (-not $apiBlock) {
    Write-Err2 "找到 $ApiHost 的 server 块，但不含 listen 443。请确认生产站点结构后再执行。未做任何修改。"
    exit 2
}
if (-not ($apiBlock.Text -match 'ssl_certificate\s')) {
    Write-Warn2 '该 443 块未检测到 ssl_certificate 指令（可能通过 include 引入），继续执行。'
}

# 其它站点若也配置了 /ws，仅提示，不擅自删除
$otherWs = @($blocks | Where-Object { (Get-ServerName $_.Text) -notmatch [regex]::Escape($ApiHost) -and (Get-LocationSpan $_.Text '/ws') } |
    ForEach-Object { Get-ServerName $_.Text })
if ($otherWs.Count -gt 0) {
    Write-Warn2 "注意：以下站点也配置了 /ws，将保留不动：$($otherWs -join ', ')"
}

# ---------------------------------------------------------------------------
# 2. 生成补丁
# ---------------------------------------------------------------------------
$wsLines = @(
    '    #---------- 实时同步 WebSocket（由 patch-nginx-ws 写入）----------'
    '    location /ws {'
    "        proxy_pass http://127.0.0.1:$WsPort;"
    '        proxy_http_version 1.1;'
    '        proxy_set_header Upgrade $http_upgrade;'
    '        proxy_set_header Connection "upgrade";'
    '        proxy_set_header Host $host;'
    '        proxy_set_header X-Real-IP $remote_addr;'
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;'
    '        proxy_set_header X-Forwarded-Proto $scheme;'
    '        proxy_read_timeout 600s;'
    '        proxy_send_timeout 600s;'
    '        proxy_buffering off;'
    '        proxy_cache off;'
    '    }'
)
$wsBlockText = $wsLines -join $nl

$wsSpanInApi = Get-LocationSpan $apiBlock.Text '/ws'
$action = ''
$newText = $text
if ($wsSpanInApi) {
    $existing = $apiBlock.Text.Substring($wsSpanInApi.Start, $wsSpanInApi.Length)
    if (Test-WsBlockHealthy $existing $WsPort) {
        Write-Ok 'api 443 块内已存在正确的 /ws 配置，无需修改。'
        if (-not $SkipVerify -and -not $DryRun) {
            Write-Step '将仅执行 wss 握手验证…'
        } else {
            exit 0
        }
        $action = 'none'
    } else {
        $absoluteStart = $apiBlock.Start + $wsSpanInApi.Start
        $newText = $text.Substring(0, $absoluteStart) + $wsBlockText + $text.Substring($absoluteStart + $wsSpanInApi.Length)
        $action = 'replace'
        Write-Warn2 '检测到 /ws 存在但配置不完整/上游不正确，将整块替换为标准配置。'
    }
} else {
    # 在 api 块结束的 } 前插入
    $closeIndex = $apiBlock.Start + $apiBlock.Length - 1
    $prefix = $text.Substring(0, $closeIndex)
    $suffix = $text.Substring($closeIndex)
    if (-not $prefix.EndsWith($nl)) { $prefix += $nl }
    $newText = $prefix + $wsBlockText + $nl + $suffix
    $action = 'insert'
    Write-Step 'api 443 块内未发现 /ws，将新增 location /ws。'
}

if ($DryRun) {
    Write-Host ''
    Write-Host '---------- 补丁预览 ----------' -ForegroundColor Cyan
    Write-Host $wsBlockText
    Write-Host '------------------------------' -ForegroundColor Cyan
    if ($PreviewPath) {
        $previewDir = Split-Path -Parent $PreviewPath
        if ($previewDir -and -not (Test-Path $previewDir)) { New-Item -ItemType Directory -Path $previewDir -Force | Out-Null }
        [System.IO.File]::WriteAllText($PreviewPath, $newText, (New-Object System.Text.UTF8Encoding($hasBom)))
        Write-Ok "候选配置已导出：$PreviewPath"
    }
    Write-Ok "DryRun 完成（动作：$action），未修改线上配置。"
    exit 0
}

if ($action -eq 'none') {
    Write-Ok '无需修改。'
    if ($SkipVerify) { exit 0 }
} else {
    if (-not (Test-Path $nginxExe)) {
        Write-Err2 "未找到 $nginxExe，未做任何修改。"
        exit 2
    }

    # -----------------------------------------------------------------------
    # 3. 先用候选配置做语法校验，避免写坏线上文件
    # -----------------------------------------------------------------------
    $stamp = Get-Date -Format 'yyyyMMddHHmmss'
    $candidate = "$NginxConf.ws-candidate-$stamp"
    $backup = "$NginxConf.bak-ws-$stamp"
    $enc = New-Object System.Text.UTF8Encoding($hasBom)
    [System.IO.File]::WriteAllText($candidate, $newText, $enc)

    Write-Step "校验候选配置：$candidate"
    # 与 nginx 前缀保持相对路径（生产默认 conf\nginx.conf）；自定义目录则用绝对路径
    $confDir = (Split-Path -Parent $NginxConf).TrimEnd('\')
    $defaultDir = (Join-Path $NginxHome 'conf').TrimEnd('\')
    $candidateArg = if ($confDir -ieq $defaultDir) { Join-Path 'conf' (Split-Path $candidate -Leaf) } else { $candidate }
    $testOut = (& $nginxExe -p $NginxHome -t -c $candidateArg 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) {
        Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
        Write-Err2 '候选配置语法校验失败，已放弃修改（线上文件未动）：'
        Write-Host $testOut
        exit 1
    }
    Write-Ok '候选配置语法校验通过。'

    # -----------------------------------------------------------------------
    # 4. 备份 → 落地 → reload（失败自动回滚）
    # -----------------------------------------------------------------------
    try {
        Copy-Item -LiteralPath $NginxConf -Destination $backup -Force
        Write-Ok "已备份：$backup"
        Move-Item -LiteralPath $candidate -Destination $NginxConf -Force
    } catch {
        Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
        Write-Err2 "写入配置失败，线上文件未修改：$($_.Exception.Message)"
        exit 1
    }
    Write-Step '执行 nginx -s reload …'
    $reloadOut = (& $nginxExe -p $NginxHome -s reload 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) {
        Write-Err2 'reload 失败，正在回滚…'
        Copy-Item -LiteralPath $backup -Destination $NginxConf -Force
        $null = & $nginxExe -p $NginxHome -s reload 2>&1
        Write-Err2 '已回滚到修改前配置。reload 输出：'
        Write-Host $reloadOut
        exit 1
    }
    Start-Sleep -Seconds 1
    $procs = @(Get-Process nginx -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) {
        Write-Warn2 'reload 命令返回成功，但未检测到 nginx 进程，请人工确认。'
    } else {
        Write-Ok "reload 完成，nginx 进程数 $($procs.Count)。"
    }
    Write-Ok "补丁已生效（动作：$action，备份：$backup）"
}

# ---------------------------------------------------------------------------
# 5. 修复后握手验证
# ---------------------------------------------------------------------------
if (-not $SkipVerify) {
    Write-Step "验证 wss://$ApiHost/ws …"
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $ws = New-Object System.Net.WebSockets.ClientWebSocket
        $cts = New-Object System.Threading.CancellationTokenSource
        $cts.CancelAfter(8000)
        $ws.ConnectAsync([Uri]"wss://$ApiHost/ws", $cts.Token).GetAwaiter().GetResult()
        if ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
            $buf = New-Object byte[] 4096
            $seg = New-Object System.ArraySegment[byte] -ArgumentList @(, $buf)
            $rx = $ws.ReceiveAsync($seg, $cts.Token).GetAwaiter().GetResult()
            $msg = [Text.Encoding]::UTF8.GetString($buf, 0, $rx.Count)
            Write-Ok "握手成功，首帧：$msg"
            try { $ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'done', [System.Threading.CancellationToken]::None).Wait(2000) | Out-Null } catch { }
        } else {
            Write-Warn2 "连接状态异常：$($ws.State)"
        }
        $ws.Dispose()
    } catch {
        Write-Warn2 "握手验证未通过：$($_.Exception.Message)"
        Write-Warn2 "排查：404=location 添加位置不对；502=3002 网关未启动；400=缺少 Upgrade 头。"
    }
}

exit 0
