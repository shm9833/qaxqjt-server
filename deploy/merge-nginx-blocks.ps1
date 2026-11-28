<#
.SYNOPSIS
    秦安县秦剧团云端预约系统：把 4 个 server 块合并进现有 nginx.conf（不整文件覆盖）

.DESCRIPTION
    以 deploy\nginx-server-blocks.conf 为片段来源，按「listen 端口 + server_name」匹配现有块：
      * 片段中已存在同名块 → 用片段块替换该块（保留文件其余全部内容）
      * 片段中不存在的块   → 追加到 http { } 末尾
    默认只预览、不改文件；必须显式加 -Apply 才写入。
    写入前先对候选配置执行 nginx -t，通过后才备份并落地；reload 失败自动回滚。

    安全策略：
      * 检测到同名块且未指定 -ReplaceExisting 时，直接中止（exit 2），并列出
        现有块内的 location 清单，避免覆盖掉 IP 白名单等自定义规则。
      * 如现有配置已有 default_server，片段中的 default_server 会被自动移除，
        防止 "a duplicate default server" 报错。

    退出码：0 = 预览完成/执行成功；1 = 执行失败（已回滚）；2 = 冲突或前置条件不满足（未改动）

.PARAMETER NginxHome
    nginx 安装目录，默认 C:\nginx

.PARAMETER NginxConf
    现有配置路径，默认 <NginxHome>\conf\nginx.conf

.PARAMETER SnippetPath
    片段文件，默认与本脚本同目录的 nginx-server-blocks.conf

.PARAMETER ReplaceExisting
    允许用片段块替换现有同名 server 块（不加则遇到同名块即中止）

.PARAMETER Apply
    真正写入并 reload；不加时为预览模式

.PARAMETER PreviewPath
    预览模式下把候选配置导出到该路径，便于人工 diff

.EXAMPLE
    # 1) 预览（推荐先跑，看会替换哪些块、原块里有哪些 location）
    powershell -ExecutionPolicy Bypass -File C:\qaxqjt\merge-nginx-blocks.ps1

.EXAMPLE
    # 2) 预览并确认替换方案，导出候选文件
    powershell -ExecutionPolicy Bypass -File C:\qaxqjt\merge-nginx-blocks.ps1 `
        -ReplaceExisting -PreviewPath C:\qaxqjt\nginx.conf.preview

.EXAMPLE
    # 3) 正式合并
    powershell -ExecutionPolicy Bypass -File C:\qaxqjt\merge-nginx-blocks.ps1 -ReplaceExisting -Apply
#>
[CmdletBinding()]
param(
    [string]$NginxHome = 'C:\nginx',
    [string]$NginxConf = '',
    [string]$SnippetPath = '',
    [switch]$ReplaceExisting,
    [switch]$Apply,
    [string]$PreviewPath = ''
)

$ErrorActionPreference = 'Stop'
if (-not $NginxConf) { $NginxConf = Join-Path $NginxHome 'conf\nginx.conf' }
if (-not $SnippetPath) {
    $base = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
    $SnippetPath = Join-Path $base 'nginx-server-blocks.conf'
}
$nginxExe = Join-Path $NginxHome 'nginx.exe'

function Write-Step { param([string]$Text) Write-Host "[merge] $Text" -ForegroundColor Cyan }
function Write-Ok { param([string]$Text) Write-Host "[merge] $Text" -ForegroundColor Green }
function Write-Warn2 { param([string]$Text) Write-Host "[merge] $Text" -ForegroundColor Yellow }
function Write-Err2 { param([string]$Text) Write-Host "[merge] $Text" -ForegroundColor Red }

function Read-Conf {
    param([string]$Path)
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
    $strict = New-Object System.Text.UTF8Encoding($false, $true)
    if ($hasBom -and $bytes.Length -gt 3) {
        $body = $bytes[3..($bytes.Length - 1)]
    } else {
        $body = $bytes
    }
    $text = $strict.GetString($body)
    if ($text.Length -gt 0 -and $text[0] -eq [char]0xFEFF) { $text = $text.Substring(1) }
    return [pscustomobject]@{ Text = $text; HasBom = $hasBom }
}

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

function Get-ListenPort {
    param([string]$Block)
    $m = [regex]::Match($Block, 'listen\s+([^;]+);')
    if (-not $m.Success) { return '' }
    $p = [regex]::Match($m.Groups[1].Value, '\d{2,5}')
    if ($p.Success) { return $p.Value }
    return ''
}

function Get-Names {
    param([string]$Block)
    $m = [regex]::Match($Block, 'server_name\s+([^;]+);')
    if (-not $m.Success) { return @() }
    return @($m.Groups[1].Value -split '\s+' | Where-Object { $_ } | ForEach-Object { $_.Trim('"', "'") })
}

function Test-NameOverlap {
    param($A, $B)
    foreach ($x in $A) {
        foreach ($y in $B) { if ($x -ieq $y) { return $true } }
    }
    return $false
}

function Get-Locations {
    param([string]$Block)
    return @([regex]::Matches($Block, 'location\s+([^{]+?)\s*\{') | ForEach-Object { $_.Groups[1].Value.Trim() })
}

function Get-HttpCloseIndex {
    param([string]$Text)
    $m = [regex]::Match($Text, '(?m)^\s*http\s*\{')
    if (-not $m.Success) { return -1 }
    $i = $m.Index + $m.Length - 1
    $depth = 0
    while ($i -lt $Text.Length) {
        $ch = $Text[$i]
        if ($ch -eq '{') { $depth++ }
        elseif ($ch -eq '}') {
            $depth--
            if ($depth -eq 0) { return $i }
        }
        $i++
    }
    return -1
}

function Get-BlockIndent {
    param([string]$Text, [int]$Start)
    $lineStart = 0
    if ($Start -gt 0) { $lineStart = $Text.LastIndexOf("`n", $Start - 1) + 1 }
    $prefix = $Text.Substring($lineStart, $Start - $lineStart)
    if ($prefix -match '^[ \t]*$') { return $prefix }
    return ''
}

function Add-Indent {
    param([string]$Text, [string]$Indent, [string]$Nl)
    if (-not $Indent) { return $Text }
    $lines = $Text -split '\r?\n'
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i].Trim().Length -gt 0) { $lines[$i] = $Indent + $lines[$i] }
    }
    return ($lines -join $Nl)
}

# ---------------------------------------------------------------------------
# 1. 读取与匹配
# ---------------------------------------------------------------------------
foreach ($p in @($NginxConf, $SnippetPath)) {
    if (-not (Test-Path -LiteralPath $p)) {
        Write-Err2 "文件不存在：$p"
        exit 2
    }
}
$conf = Read-Conf $NginxConf
$snip = Read-Conf $SnippetPath
$text = $conf.Text
$nl = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }

$existing = @(Get-ServerBlocks $text)
$snippetBlocks = @(Get-ServerBlocks $snip.Text)
if ($snippetBlocks.Count -eq 0) {
    Write-Err2 '片段文件中未解析到 server 块，已中止。'
    exit 2
}

$consumed = New-Object System.Collections.Generic.List[int]
$replacements = @()
foreach ($e in $existing) {
    $eport = Get-ListenPort $e.Text
    if (-not $eport) { continue }
    $enames = Get-Names $e.Text
    if ($enames.Count -eq 0) { continue }
    $matched = @()
    for ($i = 0; $i -lt $snippetBlocks.Count; $i++) {
        if ($consumed.Contains($i)) { continue }
        $s = $snippetBlocks[$i]
        if ((Get-ListenPort $s.Text) -ne $eport) { continue }
        if (Test-NameOverlap $enames (Get-Names $s.Text)) { $matched += $i }
    }
    if ($matched.Count -gt 0) {
        foreach ($i in $matched) { $consumed.Add($i) }
        $replacements += [pscustomobject]@{ Existing = $e; Indexes = $matched }
    }
}
$appends = @(0..($snippetBlocks.Count - 1) | Where-Object { -not $consumed.Contains($_) })

Write-Step ("现有 server 块 {0} 个；片段 {1} 个；将替换 {2} 个，新增 {3} 个" -f `
    $existing.Count, $snippetBlocks.Count, $replacements.Count, $appends.Count)

foreach ($r in $replacements) {
    $e = $r.Existing
    $enames = (Get-Names $e.Text) -join ','
    $locs = @(Get-Locations $e.Text)
    $locText = if ($locs.Count -gt 0) { ($locs -join ' | ') } else { '（无 location）' }
    if ($locText.Length -gt 120) { $locText = $locText.Substring(0, 120) + '…' }
    Write-Host ("  替换  端口 {0}  现有[{1}]  原块 location：{2}" -f (Get-ListenPort $e.Text), $enames, $locText) -ForegroundColor Yellow
}
foreach ($i in $appends) {
    Write-Host ("  新增  端口 {0}  片段[{1}]" -f (Get-ListenPort $snippetBlocks[$i].Text), ((Get-Names $snippetBlocks[$i].Text) -join ',')) -ForegroundColor Gray
}

if ($replacements.Count -gt 0 -and -not $ReplaceExisting) {
    Write-Host ''
    Write-Err2 '检测到与片段同名的现有 server 块，为避免误删自定义规则，未做任何修改。'
    Write-Err2 '请核对上面每个「原块 location」是否都已被片段覆盖；确认后用 -ReplaceExisting 重跑；'
    Write-Err2 '若原块含 IP 白名单、额外 location 等，请改用片段文件手工合并。'
    exit 2
}

# ---------------------------------------------------------------------------
# 2. 计算 default_server 冲突（现有保留块已有 default 时，移除片段的 default_server）
# ---------------------------------------------------------------------------
$replacedStarts = @($replacements | ForEach-Object { $_.Existing.Start })
$survivingDefaultPorts = @()
foreach ($e in $existing) {
    if ($replacedStarts -contains $e.Start) { continue }
    if ($e.Text -match 'listen\s+[^;]*default_server') { $survivingDefaultPorts += (Get-ListenPort $e.Text) }
}
$snippetTexts = @()
for ($i = 0; $i -lt $snippetBlocks.Count; $i++) {
    $t = $snippetBlocks[$i].Text
    if (($survivingDefaultPorts -contains (Get-ListenPort $t)) -and ($t -match 'default_server')) {
        $t = $t -replace '\s+default_server', ''
        Write-Warn2 ("片段端口 {0} 的 default_server 会被移除（现有配置已保留默认站点）" -f (Get-ListenPort $snippetBlocks[$i].Text))
    }
    $snippetTexts += $t
}

# ---------------------------------------------------------------------------
# 3. 生成候选配置
# ---------------------------------------------------------------------------
$newText = $text
$edits = @()
foreach ($r in $replacements) {
    $ordered = @($r.Indexes | Sort-Object)
    $indent = Get-BlockIndent $text $r.Existing.Start
    $replacement = Add-Indent ((@($ordered | ForEach-Object { $snippetTexts[$_] }) -join ($nl + $nl))) $indent $nl
    $edits += [pscustomobject]@{ Start = $r.Existing.Start; Length = $r.Existing.Length; Text = $replacement }
}
foreach ($ed in ($edits | Sort-Object Start -Descending)) {
    $newText = $newText.Substring(0, $ed.Start) + $ed.Text + $newText.Substring($ed.Start + $ed.Length)
}
if ($appends.Count -gt 0) {
    $close = Get-HttpCloseIndex $newText
    if ($close -lt 0) {
        Write-Err2 '未在现有配置中定位到 http { } 块，无法追加，已中止。'
        exit 2
    }
    $appendIndent = '    '
    if ($existing.Count -gt 0) { $appendIndent = Get-BlockIndent $text $existing[0].Start }
    $insert = Add-Indent ((@($appends | ForEach-Object { $snippetTexts[$_] }) -join ($nl + $nl))) $appendIndent $nl
    $prefix = $newText.Substring(0, $close)
    if (-not $prefix.EndsWith($nl)) { $prefix += $nl }
    $newText = $prefix + $nl + $insert + $nl + $newText.Substring($close)
}

if ($PreviewPath) {
    [System.IO.File]::WriteAllText($PreviewPath, $newText, (New-Object System.Text.UTF8Encoding($conf.HasBom)))
    Write-Ok "候选配置已导出：$PreviewPath"
}

if (-not $Apply) {
    Write-Ok '预览模式：未修改线上配置。确认无误后加 -ReplaceExisting -Apply 执行。'
    exit 0
}
if (-not (Test-Path $nginxExe)) {
    Write-Err2 "未找到 $nginxExe，未做任何修改。"
    exit 2
}

# ---------------------------------------------------------------------------
# 4. 候选配置语法校验 → 备份 → 落地 → reload（失败回滚）
# ---------------------------------------------------------------------------
$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$candidate = "$NginxConf.merge-candidate-$stamp"
$backup = "$NginxConf.bak-merge-$stamp"
[System.IO.File]::WriteAllText($candidate, $newText, (New-Object System.Text.UTF8Encoding($conf.HasBom)))

$confDir = (Split-Path -Parent $NginxConf).TrimEnd('\')
$defaultDir = (Join-Path $NginxHome 'conf').TrimEnd('\')
$candidateArg = if ($confDir -ieq $defaultDir) { Join-Path 'conf' (Split-Path $candidate -Leaf) } else { $candidate }

Write-Step "校验候选配置：$candidate"
$testOut = (& $nginxExe -p $NginxHome -t -c $candidateArg 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) {
    Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
    Write-Err2 '候选配置语法校验失败，已放弃修改（线上文件未动）：'
    Write-Host $testOut
    exit 1
}
Write-Ok '候选配置语法校验通过。'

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
    Write-Err2 '已回滚到合并前配置。reload 输出：'
    Write-Host $reloadOut
    exit 1
}

Start-Sleep -Seconds 1
$procs = @(Get-Process nginx -ErrorAction SilentlyContinue)
Write-Ok ("合并完成：替换 {0} 个块、新增 {1} 个块；nginx 进程数 {2}；备份 {3}" -f `
    $replacements.Count, $appends.Count, $procs.Count, $backup)
Write-Step '下一步验收：powershell -File C:\qaxqjt\check-nginx-ws.ps1'
exit 0
