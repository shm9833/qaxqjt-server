param(
    # 默认托管 _deploy\（站点静态内容）；需要托管整个仓库时传 -Script .\_serve_local.py
    [string]$Script = ''
)
$ErrorActionPreference = 'Stop'
$PyPath = (Get-Command python).Source
if (-not $PyPath) { throw 'python not found' }
# 按脚本位置推导，避免目录改名后硬编码路径失效。
if (-not $Script) { $Script = Join-Path $PSScriptRoot '_deploy\_serve_local.py' }
if (-not (Test-Path $Script)) { throw "serve script not found: $Script" }
$ScriptPath = (Resolve-Path $Script).Path
$OutLog = 'C:\Users\hp\AppData\Local\Temp\trae-agent-toolhost\jobs\srv_out.log'
$ErrLog = 'C:\Users\hp\AppData\Local\Temp\trae-agent-toolhost\jobs\srv_err.log'
$P = Start-Process -FilePath $PyPath -ArgumentList $ScriptPath -PassThru -NoNewWindow `
    -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog
Start-Sleep -Seconds 4
if ($P.HasExited) {
    Write-Host "EXITED ExitCode=$($P.ExitCode)"
    Get-Content $OutLog -ErrorAction SilentlyContinue
    Get-Content $ErrLog -ErrorAction SilentlyContinue
    exit 1
} else {
    $R = Test-NetConnection 127.0.0.1 -Port 18089 -WarningAction SilentlyContinue
    Write-Host "PID=$($P.Id) tcp=$($R.TcpTestSucceeded)"
    try {
        $W = Invoke-WebRequest http://127.0.0.1:18089/ -UseBasicParsing -TimeoutSec 6
        Write-Host "HTTP200 len=$($W.Content.Length)"
    } catch {
        Write-Host "HTTP FAIL: $($_.Exception.Message)"
    }
    Get-Content $OutLog -ErrorAction SilentlyContinue
}
