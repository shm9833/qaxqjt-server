param(
  [string]$Root = '',
  [string]$Version = '',
  [int]$MaxAttempts = 1,
  [int]$IntervalSec = 120,
  [string]$LogFile = ''
)

# Fully automated mini program publish with whitelist-aware retry.
# ASCII-only on purpose: PowerShell 5.1 reads BOM-less .ps1 as ANSI.
#
# Implementation notes:
#   - Child output MUST be redirected to a file. Piping node output into
#     Out-String deadlocks because miniprogram-ci fork subprocesses keep the
#     stdout handle open and PowerShell waits for EOF forever.
#   - Temp logs are intentionally kept (no Remove-Item): the sandbox
#     safe-delete policy aborts the script on guarded deletions.

$ErrorActionPreference = 'Continue'

function Resolve-RealRoot {
  param([string]$Seed)
  $cur = Get-Item -LiteralPath $Seed
  $guard = 0
  while ($cur -and $cur.Target -and $guard -lt 8) {
    $t = @($cur.Target)[0]
    $cur = Get-Item -LiteralPath $t
    $guard++
  }
  return $cur.FullName
}

function Say { param([string]$m) Write-Host $m }

if (-not $Root) { $Root = Join-Path $PSScriptRoot '..' }
if (-not (Test-Path -LiteralPath $Root)) { Say 'RESULT=FAIL_ROOT'; exit 11 }
$Root = (Resolve-RealRoot -Seed $Root).TrimEnd('\')
Say ('ROOT=' + $Root)

$dist = Join-Path $Root 'dist'
if (-not (Test-Path (Join-Path $dist 'app.json'))) { Say 'RESULT=FAIL_DIST'; exit 12 }
if (-not (Test-Path (Join-Path $dist 'custom-tab-bar'))) { Say 'RESULT=FAIL_TABBAR'; exit 13 }
Say ('DIST_FILES=' + (Get-ChildItem $dist -Recurse -File).Count)

$key = $env:WX_PRIVATE_KEY
if (-not $key) { $key = 'D:\keys\private.wxfab6c9d9b9839f9e.key' }
if (-not (Test-Path -LiteralPath $key)) { Say 'RESULT=FAIL_KEY'; exit 14 }

if (-not $Version) {
  $Version = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version
}
Say ('VERSION=' + $Version)

# Force direct IPv4. miniprogram-ci skips the system proxy only when NO_PROXY
# contains the exact host; '*' does not match, so it silently used the proxy.
$env:NO_PROXY = 'servicewechat.com'
$env:no_proxy = 'servicewechat.com'
$env:NODE_OPTIONS = '--no-experimental-webstorage'
$env:WX_PRIVATE_KEY = $key
$env:WX_VERSION = $Version
if (-not $env:WX_ROBOT) { $env:WX_ROBOT = '1' }
if (-not $env:WX_DESC) {
  $env:WX_DESC = $Version + ' auto publish ' + (Get-Date -Format 'yyyy-MM-dd HH:mm')
}

if (-not $LogFile) {
  $logDir = Join-Path $env:TEMP 'wx-publish'
  if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
  $LogFile = Join-Path $logDir 'publish.log'
}

$attempt = 0
$result = 'UNKNOWN'
$blockedIp = ''
$all = ''
while ($attempt -lt $MaxAttempts) {
  $attempt++
  Say ('ATTEMPT=' + $attempt + '/' + $MaxAttempts + ' at ' + (Get-Date -Format 'HH:mm:ss'))
  $tmpLog = Join-Path $env:TEMP ('wxpub-' + [guid]::NewGuid().ToString('N') + '.log')

  Push-Location -LiteralPath $Root
  try {
    & node --dns-result-order=ipv4first scripts/upload-weapp.js *> $tmpLog
    $exitCode = $LASTEXITCODE
  } finally { Pop-Location }

  $all = ''
  if (Test-Path $tmpLog) { $all = Get-Content $tmpLog -Raw }
  if (-not $all) { $all = '' }

  $header = "`n===== attempt {0} {1} exit={2} =====" -f $attempt, (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $exitCode
  try { [System.IO.File]::AppendAllText($LogFile, $header + $all) } catch { }

  if ($all -match 'UPLOAD_OK') {
    $result = 'UPLOAD_OK'
    break
  }
  if ($all -match '-10008' -or $all -match 'invalid ip') {
    if ($all -match 'invalid ip:\s*([0-9a-fA-F:\.]+)') { $blockedIp = $Matches[1] }
    $result = 'WHITELIST_PENDING'
    Say ('BLOCKED_IP=' + $blockedIp)
    if ($attempt -lt $MaxAttempts) {
      Say ('WAIT=' + $IntervalSec + 's')
      Start-Sleep -Seconds $IntervalSec
      continue
    }
    break
  }
  $result = 'FAIL_OTHER'
  break
}

Say ('ATTEMPTS=' + $attempt)
Say ('RESULT=' + $result)
Say ('LOG=' + $LogFile)
if ($result -eq 'UPLOAD_OK') {
  foreach ($line in ($all -split "`r?`n")) {
    if ($line -match 'subVersionId|errorList|zip buffer size|appid') { Say ('  ' + $line.Trim()) }
  }
  exit 0
}
exit 1
