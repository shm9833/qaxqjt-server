<#
.SYNOPSIS
    秦安县秦剧团云端预约系统：生产环境 Nginx WebSocket 配置核查脚本（Windows Server）

.DESCRIPTION
    只读检查，不修改任何配置，输出 PASS / WARN / FAIL 清单并以退出码表示结论：
      0 = 全部通过（允许 WARN）
      1 = 存在 FAIL
    检查项：
      1. Nginx 进程、配置语法（nginx -t）、有效配置（nginx -T）
      2. api.<域名> 的 443 server 块是否存在
      3. 该块内是否含 location /ws，且 upstream 指向 127.0.0.1:3002
      4. Upgrade / Connection / HTTP1.1 / 超时 / 缓冲关闭 是否齐全
      5. /ws 是否被放错到其他 server 块
      6. /v1/realtime/ 是否配置 no-store
      7. 后端 3001 / 网关 3002 监听状态、3002 是否仅回环
      8. PM2 进程状态
      9. 本机 healthz、版本接口；公网版本接口 + Cache-Control
     10. DNS、TLS 证书有效期、wss 握手并收到 hello 消息

.PARAMETER NginxHome
    nginx 安装目录，默认 C:\nginx

.PARAMETER NginxConf
    配置文件路径，默认 <NginxHome>\conf\nginx.conf

.PARAMETER ApiHost
    API 域名，默认 api.qaxqjt.cn

.PARAMETER ApiPort
    后端 API 端口，默认 3001

.PARAMETER WsPort
    WebSocket 网关端口，默认 3002

.PARAMETER Pm2Name
    PM2 应用名，默认 qaxqjt-api

.PARAMETER SkipRuntime
    仅做静态配置检查（跳过进程/端口/HTTP/WS 探测），便于离线校验配置文件

.PARAMETER Json
    以 JSON 输出（便于远程收集与二次处理）

.EXAMPLE
    # 方式一：在服务器上直接运行（RDP 登录后）
    powershell -ExecutionPolicy Bypass -File C:\qaxqjt\check-nginx-ws.ps1

.EXAMPLE
    # 方式二：从本机通过 WinRM 远程执行（需服务器已启用 WinRM，账号具备管理员权限）
    Invoke-Command -ComputerName 1.14.106.173 -Credential (Get-Credential) `
        -FilePath .\deploy\check-nginx-ws.ps1

.EXAMPLE
    # 方式三：服务器已装 OpenSSH 时
    ssh administrator@1.14.106.173 "powershell -ExecutionPolicy Bypass -File C:\qaxqjt\check-nginx-ws.ps1 -Json"

.EXAMPLE
    # 离线校验仓库内的参考配置（不做运行时探测）
    .\check-nginx-ws.ps1 -NginxConf .\deploy\nginx-qaxqjt.conf -ApiHost _ -SkipRuntime
#>
[CmdletBinding()]
param(
    [string]$NginxHome = 'C:\nginx',
    [string]$NginxConf = '',
    [string]$ApiHost = 'api.qaxqjt.cn',
    [int]$ApiPort = 3001,
    [int]$WsPort = 3002,
    [string]$Pm2Name = 'qaxqjt-api',
    [switch]$SkipRuntime,
    [switch]$Json
)

$ErrorActionPreference = 'Continue'
if (-not $NginxConf) { $NginxConf = Join-Path $NginxHome 'conf\nginx.conf' }

$script:Results = New-Object System.Collections.ArrayList

function Add-Result {
    param([string]$Name, [string]$Status, [string]$Detail)
    [void]$script:Results.Add([pscustomobject]@{ Check = $Name; Status = $Status; Detail = $Detail })
}
function Add-Pass { param([string]$Name, [string]$Detail) Add-Result $Name 'PASS' $Detail }
function Add-Warn { param([string]$Name, [string]$Detail) Add-Result $Name 'WARN' $Detail }
function Add-Fail { param([string]$Name, [string]$Detail) Add-Result $Name 'FAIL' $Detail }

# ---------------------------------------------------------------------------
# 配置文本解析
# ---------------------------------------------------------------------------
function Get-ServerBlocks {
    param([string]$Text)
    $blocks = @()
    $index = 0
    $len = $Text.Length
    while ($index -lt $len) {
        $start = $Text.IndexOf('server', $index, [System.StringComparison]::OrdinalIgnoreCase)
        if ($start -lt 0) { break }
        $rest = $Text.Substring($start)
        $m = [regex]::Match($rest, '^server\s*\{')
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
        if ($i -lt $len) { $blocks += $Text.Substring($start, $i - $start + 1) }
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

function Get-LocationBlock {
    param([string]$Text, [string]$Path)
    $escaped = [regex]::Escape($Path)
    # 允许前置修饰符：location /ws、location = /ws、location ~ ^/api/v1/realtime/ 等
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
    return $Text.Substring($m.Index, $i - $m.Index + 1)
}

# 获取生效中的配置文本：优先 nginx -T（含 include），失败则回退读取主配置
$configText = ''
$configSource = ''
if (-not $SkipRuntime -and (Test-Path (Join-Path $NginxHome 'nginx.exe'))) {
    try {
        $dump = & (Join-Path $NginxHome 'nginx.exe') -p $NginxHome -T 2>&1
        if ($LASTEXITCODE -eq 0 -and $dump) {
            $configText = ($dump | Out-String)
            $configSource = "nginx -T（$NginxHome）"
        }
    } catch { }
}
if (-not $configText) {
    if (Test-Path -LiteralPath $NginxConf) {
        $configText = Get-Content -Raw -LiteralPath $NginxConf
        $configSource = $NginxConf
    }
}

# ---------------------------------------------------------------------------
# 1. 静态配置检查
# ---------------------------------------------------------------------------
if (-not $SkipRuntime) {
    $procs = @(Get-Process nginx -ErrorAction SilentlyContinue)
    if ($procs.Count -gt 0) {
        Add-Pass 'Nginx 进程' "运行中，进程数 $($procs.Count)"
    } else {
        Add-Fail 'Nginx 进程' '未发现 nginx.exe 进程'
    }

    $nginxExe = Join-Path $NginxHome 'nginx.exe'
    if (Test-Path $nginxExe) {
        $testOut = (& $nginxExe -p $NginxHome -t 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0) {
            Add-Pass '配置语法' (($testOut -split "`r?`n" | Select-Object -Last 2) -join ' / ')
        } else {
            Add-Fail '配置语法' (($testOut -split "`r?`n" | Select-Object -Last 3) -join ' / ')
        }
    } else {
        Add-Fail 'nginx.exe' "未找到 $nginxExe"
    }
}

if (-not $configText) {
    Add-Fail '配置文件' "无法读取：$NginxConf"
} else {
    Add-Pass '配置文件' "来源：$configSource"

    $blocks = @(Get-ServerBlocks $configText)
    $allNames = @()
    $apiBlock = $null
    $wsBlocks = @()
    foreach ($b in $blocks) {
        $sn = Get-ServerName $b
        if ($sn) { $allNames += $sn }
        if ($sn -match [regex]::Escape($ApiHost)) { $apiBlock = $b }
        if ($b -match 'location\s+[^{]*?/ws\s*\{') { $wsBlocks += $b }
    }

    if ($apiBlock) {
        Add-Pass 'api server 块' "server_name 包含 $ApiHost；共解析 $($blocks.Count) 个 server 块"

        if ($apiBlock -match 'listen\s+[^;]*443' -and $apiBlock -match 'ssl_certificate\s') {
            Add-Pass '443 + 证书' 'api 块已监听 443 且配置了 ssl_certificate'
        } else {
            Add-Fail '443 + 证书' 'api 块缺少 listen 443 或 ssl_certificate'
        }

        $wsBlock = Get-LocationBlock $apiBlock '/ws'
        if ($wsBlock) {
            Add-Pass 'location /ws' '存在于 api.<域名> 的 443 server 块内'

            if ($wsBlock -match 'proxy_pass\s+http://(?:127\.0\.0\.1|localhost):' + $WsPort + '\s*;') {
                Add-Pass 'WS 上游' "proxy_pass 指向 127.0.0.1:$WsPort"
            } else {
                $pm = [regex]::Match($wsBlock, 'proxy_pass\s+([^;]+);')
                Add-Fail 'WS 上游' ("实际为：" + $(if ($pm.Success) { $pm.Groups[1].Value.Trim() } else { '未找到 proxy_pass' }) + "，期望 127.0.0.1:$WsPort")
            }

            if ($wsBlock -match 'proxy_http_version\s+1\.1\s*;') {
                Add-Pass 'HTTP/1.1' 'proxy_http_version 1.1 已配置'
            } else {
                Add-Fail 'HTTP/1.1' '缺少 proxy_http_version 1.1，WebSocket 无法升级'
            }

            if ($wsBlock -match 'proxy_set_header\s+Upgrade\s+\$http_upgrade\s*;') {
                Add-Pass 'Upgrade 头' 'proxy_set_header Upgrade $http_upgrade 已配置'
            } else {
                Add-Fail 'Upgrade 头' '缺少 proxy_set_header Upgrade $http_upgrade'
            }

            if ($wsBlock -match 'proxy_set_header\s+Connection\s+["'']?upgrade["'']?\s*;') {
                Add-Pass 'Connection 头' 'Connection "upgrade" 已配置'
            } else {
                Add-Fail 'Connection 头' '缺少 proxy_set_header Connection "upgrade"'
            }

            $rt = [regex]::Match($wsBlock, 'proxy_read_timeout\s+(\d+)s')
            if ($rt.Success -and [int]$rt.Groups[1].Value -ge 60) {
                Add-Pass '长连接超时' "proxy_read_timeout $($rt.Groups[1].Value)s（服务端心跳 25s）"
            } elseif ($rt.Success) {
                Add-Warn '长连接超时' "proxy_read_timeout $($rt.Groups[1].Value)s 偏短，建议 ≥ 120s"
            } else {
                Add-Warn '长连接超时' '未显式配置 proxy_read_timeout，将使用默认 60s'
            }

            if ($wsBlock -match 'proxy_buffering\s+off\s*;') {
                Add-Pass '缓冲关闭' 'proxy_buffering off 已配置'
            } else {
                Add-Warn '缓冲关闭' '未配置 proxy_buffering off，推送可能被缓冲'
            }
        } else {
            Add-Fail 'location /ws' 'api.<域名> 的 443 server 块内未找到 location /ws'
        }

        $rtBlock = Get-LocationBlock $apiBlock '/api/v1/realtime/'
        if (-not $rtBlock) { $rtBlock = Get-LocationBlock $apiBlock '/v1/realtime/' }
        if ($rtBlock) {
            if ($rtBlock -match 'no-store') {
                Add-Pass 'realtime 接口' '/api/v1/realtime/ 已配置 no-store'
            } else {
                Add-Warn 'realtime 接口' '存在 /api/v1/realtime/ 但未见 no-store，可能被 CDN/浏览器缓存'
            }
        } else {
            Add-Warn 'realtime 接口' '未单独配置 /api/v1/realtime/，将走通用 /api/ 规则'
        }
    } else {
        Add-Fail 'api server 块' "未找到 server_name 包含 $ApiHost 的 server 块（现有：$($allNames -join ', ')）"
    }

    if ($wsBlocks.Count -gt 0) {
        $wrong = @($wsBlocks | Where-Object { (Get-ServerName $_) -notmatch [regex]::Escape($ApiHost) } | ForEach-Object { Get-ServerName $_ })
        if ($wrong.Count -gt 0) {
            Add-Warn '/ws 位置' "同时出现在非 api 站点：$($wrong -join ', ')"
        }
    } else {
        Add-Warn '/ws 位置' '全部 server 块中均未发现 location /ws'
    }
}

# ---------------------------------------------------------------------------
# 2. 运行时检查
# ---------------------------------------------------------------------------
if (-not $SkipRuntime) {
    function Get-ListeningRows {
        param([int]$Port)
        $rows = @()
        $lines = & netstat -ano 2>$null | Select-String -Pattern 'LISTENING'
        foreach ($l in $lines) {
            if ($l.Line -match "^\s*TCP\s+(\S+):$Port\s+\S+\s+LISTENING\s+(\d+)") {
                $rows += [pscustomobject]@{ Address = $matches[1]; Pid = [int]$matches[2] }
            }
        }
        return $rows
    }

    $wsRows = @(Get-ListeningRows $WsPort)
    if ($wsRows.Count -eq 0) {
        Add-Fail "端口 $WsPort" '网关未监听（请确认已 npm i ws 并 pm2 reload）'
    } else {
        $public = @($wsRows | Where-Object { $_.Address -notin @('127.0.0.1', '[::1]') })
        if ($public.Count -gt 0) {
            Add-Warn "端口 $WsPort" "监听地址含非回环：$($public.Address -join ', ')，建议仅绑定 127.0.0.1"
        } else {
            Add-Pass "端口 $WsPort" "仅回环监听，PID=$($wsRows[0].Pid)"
        }
    }

    $apiRows = @(Get-ListeningRows $ApiPort)
    if ($apiRows.Count -gt 0) {
        Add-Pass "端口 $ApiPort" "API 已监听，PID=$($apiRows[0].Pid)"
    } else {
        Add-Fail "端口 $ApiPort" 'API 未启动'
    }

    $pm2 = Get-Command pm2.cmd -ErrorAction SilentlyContinue
    if (-not $pm2) { $pm2 = Get-Command pm2 -ErrorAction SilentlyContinue }
    if ($pm2) {
        try {
            $list = (& $pm2.Source jlist 2>$null | Out-String)
            $apps = @($list | ConvertFrom-Json) | Where-Object { $_.name -eq $Pm2Name }
            if ($apps.Count -eq 0) {
                Add-Warn 'PM2' "未找到应用 $Pm2Name"
            } else {
                $online = @($apps | Where-Object { $_.pm2_env.status -eq 'online' })
                if ($online.Count -gt 0) {
                    Add-Pass 'PM2' "$Pm2Name 在线实例 $($online.Count)/$($apps.Count)"
                } else {
                    Add-Fail 'PM2' "$Pm2Name 无 online 实例（当前：$($apps[0].pm2_env.status)）"
                }
            }
        } catch {
            Add-Warn 'PM2' "无法解析 pm2 jlist：$($_.Exception.Message)"
        }
    } else {
        Add-Warn 'PM2' '未找到 pm2 命令'
    }

    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$ApiPort/v1/healthz" -UseBasicParsing -TimeoutSec 10
        if ($r.StatusCode -eq 200) { Add-Pass '本机 healthz' "HTTP $($r.StatusCode)" }
        else { Add-Fail '本机 healthz' "HTTP $($r.StatusCode)" }
    } catch {
        Add-Fail '本机 healthz' $_.Exception.Message
    }

    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$ApiPort/v1/realtime/version?since=0" -UseBasicParsing -TimeoutSec 10
        $cc = ($r.Headers['Cache-Control'] -join ',')
        if ($r.StatusCode -eq 200) {
            if ($cc -match 'no-store') { Add-Pass '本机版本接口' "HTTP 200，Cache-Control: $cc" }
            else { Add-Warn '本机版本接口' "HTTP 200，但缺少 no-store：$cc" }
        } else {
            Add-Fail '本机版本接口' "HTTP $($r.StatusCode)"
        }
    } catch {
        Add-Fail '本机版本接口' $_.Exception.Message
    }

    try {
        $ips = [System.Net.Dns]::GetHostAddresses($ApiHost) | Where-Object { $_.AddressFamily -eq 'InterNetwork' }
        if ($ips) { Add-Pass 'DNS' "$ApiHost → $($ips.IPAddressToString -join ', ')" }
        else { Add-Fail 'DNS' "$ApiHost 未解析到 IPv4 地址" }
    } catch {
        Add-Fail 'DNS' $_.Exception.Message
    }

    try {
        $r = Invoke-WebRequest -Uri "https://$ApiHost/v1/realtime/version?since=0" -UseBasicParsing -TimeoutSec 15
        $cc = ($r.Headers['Cache-Control'] -join ',')
        if ($r.StatusCode -eq 200 -and $cc -match 'no-store') {
            Add-Pass '公网版本接口' "HTTPS 200，Cache-Control: $cc"
        } elseif ($r.StatusCode -eq 200) {
            Add-Warn '公网版本接口' "HTTPS 200，但无 no-store（检查 Nginx 是否命中 realtime 规则）"
        } else {
            Add-Fail '公网版本接口' "HTTP $($r.StatusCode)"
        }
    } catch {
        Add-Fail '公网版本接口' $_.Exception.Message
    }

    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $tcp = New-Object System.Net.Sockets.TcpClient
        $iar = $tcp.BeginConnect($ApiHost, 443, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne(8000)) { throw 'TCP 443 连接超时' }
        $tcp.EndConnect($iar)
        $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, { param($s, $c, $ch, $e) return $true })
        $ssl.AuthenticateAsClient($ApiHost)
        $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
        $days = [math]::Floor(($cert.NotAfter - (Get-Date)).TotalDays)
        if ($days -ge 15) { Add-Pass 'TLS 证书' "到期 $($cert.NotAfter.ToString('yyyy-MM-dd'))，剩余 $days 天" }
        else { Add-Warn 'TLS 证书' "仅剩 $days 天，请检查 lego 续期任务" }
        $ssl.Dispose(); $tcp.Close()
    } catch {
        Add-Fail 'TLS 证书' $_.Exception.Message
    }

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
            $text = [Text.Encoding]::UTF8.GetString($buf, 0, $rx.Count)
            $type = ''
            try { $type = ($text | ConvertFrom-Json).type } catch { }
            if ($type -eq 'hello') {
                Add-Pass 'wss 握手' "wss://$ApiHost/ws 已建立并收到 hello"
            } else {
                Add-Warn 'wss 握手' "已建立，但首帧非 hello：$($text.Substring(0, [Math]::Min(120, $text.Length)))"
            }
            try {
                $ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'check-done', [System.Threading.CancellationToken]::None).Wait(2000) | Out-Null
            } catch { }
        } else {
            Add-Fail 'wss 握手' "状态 $($ws.State)，未升级成功"
        }
        $ws.Dispose()
    } catch {
        Add-Fail 'wss 握手' ("$($_.Exception.Message)（404=location 位置不对；502=3002 未启动；400=缺少 Upgrade 头）")
    }
}

# ---------------------------------------------------------------------------
# 3. 汇总输出
# ---------------------------------------------------------------------------
$fail = @($script:Results | Where-Object { $_.Status -eq 'FAIL' })
$warn = @($script:Results | Where-Object { $_.Status -eq 'WARN' })
$pass = @($script:Results | Where-Object { $_.Status -eq 'PASS' })
$exitCode = if ($fail.Count -gt 0) { 1 } else { 0 }

if ($Json) {
    $payload = [pscustomobject]@{
        host        = $env:COMPUTERNAME
        apiHost     = $ApiHost
        checkedAt   = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        configSource = $configSource
        summary     = [pscustomobject]@{ pass = $pass.Count; warn = $warn.Count; fail = $fail.Count; exitCode = $exitCode }
        results     = $script:Results
    }
    $payload | ConvertTo-Json -Depth 6
} else {
    Write-Host ''
    Write-Host '================ Nginx WebSocket 核查结果 ================' -ForegroundColor Cyan
    Write-Host ("主机：{0}    目标：{1}    配置来源：{2}" -f $env:COMPUTERNAME, $ApiHost, $configSource)
    Write-Host ''
    $script:Results | Format-Table -AutoSize -Wrap | Out-Host
    Write-Host ("统计：PASS {0} / WARN {1} / FAIL {2}" -f $pass.Count, $warn.Count, $fail.Count) -ForegroundColor $(if ($fail.Count -gt 0) { 'Red' } elseif ($warn.Count -gt 0) { 'Yellow' } else { 'Green' })
    if ($fail.Count -gt 0) {
        Write-Host 'FAIL 明细：' -ForegroundColor Red
        $fail | ForEach-Object { Write-Host ("  - {0}：{1}" -f $_.Check, $_.Detail) -ForegroundColor Red }
    }
    Write-Host '=========================================================' -ForegroundColor Cyan
}

exit $exitCode
