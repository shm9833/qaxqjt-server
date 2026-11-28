# qaxqjt - deploy WeChat mini-program QR entry (replace QR -> sync -> EdgeOne deploy -> verify)
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads .ps1 as ANSI when no BOM.
#
# Usage (run from the qaxqjt project root):
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy-miniprogram-qr.ps1 -Preflight
#       checks + sync only, no upload
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy-miniprogram-qr.ps1
#       full run: checks + sync + EdgeOne Pages deploy + online verify
#   ... -Force
#       allow deploying the trial QR code (source: "体验版（11月21日前有效）", expires 2026-11-21)
#
# Exit codes:
#   0 ok
#   2 bad root / missing CLI
#   3 local preflight failed
#   4 deploy URL not found
#   5 trial QR still in place (use -Force to override)
#   1 online verification failed
param(
  [string]$Root = '',
  [string]$Project = 'qaxqjt-upload',
  [string]$Env = 'production',
  [string]$TrialMd5 = '4B73B56D',
  [switch]$Force,
  [switch]$Preflight
)

$ErrorActionPreference = 'Stop'
$Files = @('index.html', 'booking.html', 'css\style.css', 'img\miniprogram-qr.png')
$QrFile = 'img\miniprogram-qr.png'
$cli = 'D:\npm-global\node_modules\edgeone\edgeone-dist\cli.js'

if (-not $Root) { $Root = (Get-Location).Path }
if (-not (Test-Path (Join-Path $Root 'index.html'))) {
  Write-Host "ROOT_INVALID $Root (index.html not found; cd to project root or pass -Root)"
  exit 2
}
if (-not (Test-Path $cli)) { Write-Host "CLI_MISSING $cli"; exit 2 }
Write-Host "ROOT=$Root"

function Get-Md5([string]$Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm MD5).Hash
}

Write-Host "== 1) local preflight =="
$fail = 0
$ver = ''
foreach ($f in $Files) {
  $src = Join-Path $Root $f
  if (-not (Test-Path $src)) { Write-Host "  MISSING $f"; $fail++; continue }
  Write-Host ("  OK      {0} {1}B md5={2}" -f $f, (Get-Item $src).Length, (Get-Md5 $src).Substring(0, 8))
}

$idx = Join-Path $Root 'index.html'
$bkg = Join-Path $Root 'booking.html'
if ((Test-Path $idx) -and (Test-Path $bkg)) {
  $v1 = (Select-String -LiteralPath $idx -Pattern 'style\.css\?v=([0-9a-z]+)').Matches
  $v2 = (Select-String -LiteralPath $bkg -Pattern 'style\.css\?v=([0-9a-z]+)').Matches
  if ($v1.Count -eq 0 -or $v2.Count -eq 0) {
    Write-Host "  FAIL    css version marker not found"; $fail++
  } else {
    $ver = $v1[0].Groups[1].Value
    if ($v1[0].Groups[1].Value -ne $v2[0].Groups[1].Value) {
      Write-Host ("  FAIL    css version mismatch index={0} booking={1}" -f $v1[0].Groups[1].Value, $v2[0].Groups[1].Value); $fail++
    } else {
      Write-Host "  OK      css version $ver (both pages)"
    }
  }
  foreach ($p in @($idx, $bkg)) {
    $name = Split-Path $p -Leaf
    $cards = (Select-String -LiteralPath $p -Pattern 'class="mp-entry" id="mp-entry"').Count
    $btns = (Select-String -LiteralPath $p -Pattern 'href="#mp-entry"').Count
    $imgs = (Select-String -LiteralPath $p -Pattern 'img/miniprogram-qr\.png').Count
    if ($cards -eq 1 -and $btns -eq 1 -and $imgs -eq 1) {
      Write-Host ("  OK      {0} entry card=1 button=1 image=1" -f $name)
    } else {
      Write-Host ("  FAIL    {0} entry card={1} button={2} image={3}" -f $name, $cards, $btns, $imgs); $fail++
    }
  }
}

$qr = Join-Path $Root $QrFile
if (Test-Path $qr) {
  $qmd5 = Get-Md5 $qr
  $qlen = (Get-Item $qr).Length
  if ($qlen -lt 3KB -or $qlen -gt 300KB) { Write-Host "  FAIL    qr size $qlen B out of 3-300 KB"; $fail++ }
  if ($qmd5.ToUpper().StartsWith($TrialMd5.ToUpper())) {
    if ($Force) {
      Write-Host "  WARN    trial QR still in place (md5=$($qmd5.Substring(0,8))); -Force given, continue"
    } else {
      Write-Host "  FAIL    trial QR still in place (md5=$($qmd5.Substring(0,8))), expires 2026-11-21"
      Write-Host "          replace img\miniprogram-qr.png with the release-version QR, or run with -Force"
      exit 5
    }
  } else {
    Write-Host "  OK      QR replaced md5=$($qmd5.Substring(0,8)) $qlen B"
  }
}

if ($fail -gt 0) { Write-Host "== PREFLIGHT FAILED ($fail) =="; exit 3 }

Write-Host "== 2) sync into publish dirs =="
foreach ($f in $Files) {
  $src = Join-Path $Root $f
  foreach ($base in @('_deploy\.edgeone\assets', '_deploy')) {
    $dst = Join-Path $Root (Join-Path $base $f)
    $dir = Split-Path $dst -Parent
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Copy-Item $src $dst -Force
  }
  Write-Host ("  SYNC    {0} -> _deploy + _deploy\.edgeone\assets" -f $f)
}

if ($Preflight) { Write-Host "== PREFLIGHT OK (no upload) =="; exit 0 }

Write-Host "== 3) EdgeOne Pages deploy =="
Push-Location $Root
try {
  $raw = & node $cli pages deploy '_deploy\.edgeone\assets' -n $Project -e $Env -a global --json 2>&1 | Out-String
} finally { Pop-Location }
Write-Host $raw

$m = [regex]::Match($raw, 'Deployment ID:\s*(\S+)')
$depId = if ($m.Success) { $m.Groups[1].Value } else { 'UNKNOWN' }
$u = [regex]::Match($raw, '"url"\s*:\s*"([^"]+)"')
if (-not $u.Success) { Write-Host "DEPLOY_URL_NOT_FOUND deploymentId=$depId"; exit 4 }
$base = $u.Groups[1].Value
$qs = ''
if ($base -match '\?(.*)$') { $qs = $Matches[1] }
$origin = ($base -replace '\?.*$', '')
Write-Host "DEPLOYMENT_ID=$depId"
Write-Host "ORIGIN=$origin"

Write-Host "== 4) online verification =="
$vfail = 0
$expect = @('class="mp-entry" id="mp-entry"', 'img/miniprogram-qr.png')
if ($ver) { $expect += ('style.css?v=' + $ver) }

foreach ($f in @('index.html', 'booking.html')) {
  $url = $origin + '/' + $f
  if ($qs) { $url = $url + '?' + $qs }
  try {
    $null = Invoke-WebRequest -Uri $url -UseBasicParsing -SessionVariable sess -TimeoutSec 30
    $c = (Invoke-WebRequest -Uri $url -UseBasicParsing -WebSession $sess -TimeoutSec 30).Content
  } catch {
    Write-Host ("  EO_ERROR {0} {1}" -f $f, $_.Exception.Message); $vfail++; continue
  }
  Write-Host ("  EO_OK    {0} {1}B" -f $f, [Text.Encoding]::UTF8.GetByteCount($c))
  foreach ($n in $expect) {
    if ($c.Contains($n)) { Write-Host "    HIT    $n" } else { Write-Host "    MISS   $n"; $vfail++ }
  }
}

$imgUrl = $origin + '/' + ($QrFile -replace '\\', '/')
if ($qs) { $imgUrl = $imgUrl + '?' + $qs }
try {
  $null = Invoke-WebRequest -Uri $imgUrl -UseBasicParsing -SessionVariable isess -TimeoutSec 30
  $r = Invoke-WebRequest -Uri $imgUrl -UseBasicParsing -WebSession $isess -TimeoutSec 30
  $remote = $r.Content
  if ($remote -is [string]) { $remote = [Text.Encoding]::GetEncoding(28591).GetBytes($remote) }
  $remoteMd5 = ([BitConverter]::ToString([Security.Cryptography.MD5]::Create().ComputeHash($remote))).Replace('-', '')
  $localMd5 = Get-Md5 $qr
  Write-Host ("  IMG      {0}B type={1}" -f $remote.Length, $r.Headers['Content-Type'])
  if ($remoteMd5 -eq $localMd5) {
    Write-Host "    OK     remote QR md5 matches local ($($localMd5.Substring(0,8)))"
  } else {
    Write-Host ("    FAIL   remote QR md5 {0} != local {1}" -f $remoteMd5.Substring(0, 8), $localMd5.Substring(0, 8)); $vfail++
  }
} catch {
  Write-Host ("  IMG_ERROR {0}" -f $_.Exception.Message); $vfail++
}

Write-Host ("== SUMMARY deployment={0} fail={1} ==" -f $depId, $vfail)
if ($vfail -gt 0) { exit 1 } else { exit 0 }
