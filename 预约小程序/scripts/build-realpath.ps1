# Build the WeChat mini program from its real (junction-resolved) path.
#
# Why this script exists:
#   C:\qaxqjt is a directory junction pointing at
#   D:\<long chinese name>\qaxqjt. Taro/webpack derives its loader `include`
#   globs from the C: style cwd, while module resolution follows realpath to the
#   D: location. The two never match, so every .tsx loader rule is skipped and
#   the build dies with:
#       ModuleParseError / "no loaders are configured to process this file"
#   Running the build with cwd set to the real path keeps both sides identical.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-realpath.ps1
#   powershell ... -File scripts\build-realpath.ps1 -Watch
#   powershell ... -File scripts\build-realpath.ps1 -Root "D:\...\qaxqjt\<mini dir>"
#
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads .ps1 as ANSI
#       unless the file has a BOM, so non-ASCII comments would be mangled.
param(
  [string]$Root = '',
  [switch]$Watch
)

$ErrorActionPreference = 'Stop'

# Resolve every ancestor of a path, replacing each junction/symlink by its target.
function Get-RealFullPath([string]$Path) {
  $full = [System.IO.Path]::GetFullPath($Path)
  $parts = $full -split '\\'
  $cur = $parts[0] + '\'
  for ($i = 1; $i -lt $parts.Length; $i++) {
    if (-not $parts[$i]) { continue }
    $cur = [System.IO.Path]::Combine($cur, $parts[$i])
    $item = Get-Item -LiteralPath $cur -Force -ErrorAction SilentlyContinue
    if ($item -and $item.Target) {
      $t = $item.Target
      if ($t -is [array]) { $t = $t[0] }
      if ($t -and (Test-Path -LiteralPath $t)) {
        $cur = [System.IO.Path]::GetFullPath([string]$t)
      }
    }
  }
  return $cur
}

# Default root = parent of the scripts/ folder this file lives in.
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }

$real = Get-RealFullPath $Root
Write-Host ("ROOT_ARG  = " + $Root)
Write-Host ("REAL_ROOT = " + $real)

$cfg = Join-Path $real 'config\index.ts'
if (-not (Test-Path -LiteralPath $cfg)) {
  Write-Host ("CONFIG_MISSING " + $cfg)
  Write-Host "Pass -Root explicitly, e.g. -Root 'D:\path\to\qaxqjt\<mini program dir>'"
  exit 3
}

Set-Location -LiteralPath $real
Write-Host ("CWD       = " + (Get-Location).Path)

$taroArgs = @('build', '--type', 'weapp')
if ($Watch) { $taroArgs += '--watch' }

# Prefer the local binary: npx would need "taro" as its first token and adds a
# network/resolution round-trip we do not want in a build script.
$localTaro = Join-Path $real 'node_modules\.bin\taro.cmd'
if (Test-Path -LiteralPath $localTaro) {
  & $localTaro @taroArgs
} else {
  & npx.cmd taro @taroArgs
}
$code = $LASTEXITCODE
Write-Host ("TARO_EXIT = " + $code)
if ($code -ne 0) { exit $code }

# Post-build summary so a broken artifact cannot slip through unnoticed.
$dist = Join-Path $real 'dist'
if (Test-Path -LiteralPath $dist) {
  $files = (Get-ChildItem -LiteralPath $dist -Recurse -File | Measure-Object).Count
  $maps = (Get-ChildItem -LiteralPath $dist -Recurse -File -Filter '*.map' | Measure-Object).Count
  $appJs = Join-Path $dist 'app.js'
  $appLines = if (Test-Path -LiteralPath $appJs) { (Get-Content -LiteralPath $appJs | Measure-Object -Line).Lines } else { -1 }
  Write-Host ("DIST      files=" + $files + " sourcemaps=" + $maps + " app.js.lines=" + $appLines)
  $tabbar = Join-Path $dist 'custom-tab-bar\index.js'
  Write-Host ("TABBAR    " + (Test-Path -LiteralPath $tabbar))
}
exit 0
