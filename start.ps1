# Starts the built app on this PC and opens the operator studio in the default browser.
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1
# Keep this file saved as UTF-8 with BOM: Windows PowerShell 5.1 reads a file
# without BOM in the system code page and garbles the Korean messages.
$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $taskRoot 'dist\index.html')) -or -not (Test-Path -LiteralPath (Join-Path $taskRoot 'dist\server\api.mjs'))) { throw '먼저 이 폴더에서 npm install과 npm run build를 실행하세요.' }
$taskNodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $taskNodeCommand) { throw 'Node.js를 찾지 못했습니다. Node.js 22.12 이상을 설치한 뒤 새 PowerShell 창에서 다시 실행하세요.' }
$taskNode = $taskNodeCommand.Source
$taskServer = Join-Path $taskRoot 'scripts\serve.mjs'
$taskPort = if ($env:SIGHTCHECK_PORT) { $env:SIGHTCHECK_PORT } else { '4173' }
$taskUrl = 'http://127.0.0.1:' + $taskPort + '/'

# True when a SightCheck server answers at the URL. -UseBasicParsing is needed
# because Windows PowerShell 5.1 fails without the Internet Explorer engine.
function Test-SightCheckServer([string]$url) {
  try {
    $health = Invoke-RestMethod -Uri ($url + 'api/health') -TimeoutSec 2
    $page = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
    return ($health.ok -eq $true -and $health.storage -eq 'filesystem' -and $page.StatusCode -eq 200)
  } catch { return $false }
}

if (Test-SightCheckServer $taskUrl) {
  Write-Host ('이미 실행 중인 서버를 엽니다: ' + $taskUrl + 'operator.html')
  Start-Process ($taskUrl + 'operator.html')
  return
}
if (-not $env:SIGHTCHECK_PORT) {
  $taskFreePort = $null
  foreach ($taskCandidate in 4173..4183) {
    $taskProbe = New-Object Net.Sockets.TcpClient
    try { $taskProbe.Connect('127.0.0.1', $taskCandidate); $taskOccupied = $true } catch { $taskOccupied = $false } finally { $taskProbe.Dispose() }
    if (-not $taskOccupied) { $taskFreePort = $taskCandidate; break }
  }
  if (-not $taskFreePort) { throw '4173~4183 포트를 모두 다른 프로그램이 쓰고 있습니다. SIGHTCHECK_PORT로 다른 포트를 지정하세요.' }
  $taskPort = [string]$taskFreePort
  $taskUrl = 'http://127.0.0.1:' + $taskPort + '/'
  $env:SIGHTCHECK_PORT = $taskPort
}
$taskProcess = Start-Process -FilePath $taskNode -ArgumentList @('"' + $taskServer + '"') -WorkingDirectory $taskRoot -WindowStyle Hidden -PassThru
$taskReady = $false
for ($taskAttempt = 0; $taskAttempt -lt 40; $taskAttempt++) {
  Start-Sleep -Milliseconds 250
  if ($taskProcess.HasExited) { break }
  if (Test-SightCheckServer $taskUrl) { $taskReady = $true; break }
}
if (-not $taskReady) {
  if (-not $taskProcess.HasExited) { Stop-Process -Id $taskProcess.Id -ErrorAction SilentlyContinue }
  throw ('서버를 시작하지 못했습니다. 다른 프로그램이 ' + $taskPort + ' 포트를 쓰고 있다면 SIGHTCHECK_PORT로 다른 포트를 지정하세요. 원인을 보려면 이 폴더에서 npm start를 실행해 보세요.')
}
Write-Host ('시야체크 서버를 창 없이 실행했습니다: ' + $taskUrl + 'operator.html')
Write-Host ('서버를 끄려면: Stop-Process -Id ' + $taskProcess.Id)
Start-Process ($taskUrl + 'operator.html')
