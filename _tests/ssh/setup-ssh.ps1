$ErrorActionPreference = 'Stop'
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$logDir = 'C:\qaxqjt-server\logs'
$log = Join-Path $logDir "ssh-setup-$ts.log"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function L($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Write-Output $line
  Add-Content -Path $log -Value $line -Encoding utf8
}

try {
  L 'START SSH setup'
  $pub = (Get-Content '\\tsclient\D\qaxqjt_ssh.pub' -Raw).Trim()
  if (-not $pub.StartsWith('ssh-ed25519 ')) { throw 'public key missing or invalid' }
  L ('public key: ' + ($pub.Substring(0, 32)) + '...')

  $cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' -ErrorAction SilentlyContinue
  if (-not $cap -or $cap.State -ne 'Installed') {
    L 'installing OpenSSH.Server capability'
    Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null
  } else {
    L 'OpenSSH.Server already installed'
  }

  Set-Service -Name sshd -StartupType Automatic
  Start-Service sshd
  L ('sshd status: ' + (Get-Service sshd).Status)

  $cfg = 'C:\ProgramData\ssh\sshd_config'
  if (Test-Path $cfg) {
    Copy-Item $cfg "$cfg.bak-ssh-$ts" -Force
    L "backup: $cfg.bak-ssh-$ts"
  }
  $lines = @(
    'Port 22',
    'PubkeyAuthentication yes',
    'PasswordAuthentication no',
    'KbdInteractiveAuthentication no',
    'AuthenticationMethods publickey',
    'MaxAuthTries 3',
    'PermitEmptyPasswords no',
    'PermitRootLogin no',
    'AllowUsers Administrator',
    'LogLevel VERBOSE',
    'Subsystem sftp sftp-server.exe',
    '',
    'Match Group administrators',
    '       AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys'
  )
  Set-Content -Path $cfg -Value $lines -Encoding ascii
  L 'sshd_config written'

  $ak = 'C:\ProgramData\ssh\administrators_authorized_keys'
  Set-Content -Path $ak -Value $pub -Encoding ascii
  icacls $ak /inheritance:r | Out-Null
  icacls $ak /grant '*S-1-5-32-544:F' | Out-Null
  icacls $ak /grant '*S-1-5-18:F' | Out-Null
  L 'administrators_authorized_keys configured'

  Get-NetFirewallRule -DisplayName 'OpenSSH*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
  Get-NetFirewallRule -DisplayName 'QAX-SSH-22' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName 'QAX-SSH-22' -Direction Inbound -Protocol TCP -LocalPort 22 -RemoteAddress '36.142.128.1' -Action Allow -Profile Any | Out-Null
  L 'firewall rule QAX-SSH-22 allows 36.142.128.1 -> tcp/22'

  Restart-Service sshd
  Start-Sleep -Seconds 2
  L ('sshd after restart: ' + (Get-Service sshd).Status)
  $listen = Get-NetTCPConnection -LocalPort 22 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listen) { L ('listening: ' + $listen.LocalAddress + ':' + $listen.LocalPort) } else { L 'WARN: no listener on 22' }
  L 'SSH_SETUP_OK'
}
catch {
  L ('SSH_SETUP_FAIL: ' + $_.Exception.Message)
  exit 1
}
