$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$gradingPidFile = Join-Path $PSScriptRoot 'data\server.pid'
if (-not (Test-Path -LiteralPath $gradingPidFile)) {
    Write-Output 'No background server found. Use Ctrl+C for a server in an open console.'
    exit 0
}
$gradingPid = [int](Get-Content -LiteralPath $gradingPidFile -Raw).Trim()
$gradingProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$gradingPid"
$gradingPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if ($gradingProcess) {
    if ($gradingProcess.CommandLine -notmatch [regex]::Escape($gradingPython) -or
        $gradingProcess.CommandLine -notmatch '\srun\.py(?:\s|$)') {
        throw 'PID belongs to a different process. Stop cancelled.'
    }
    Stop-Process -Id $gradingPid
    Write-Output 'Local server stopped.'
}
Remove-Item -LiteralPath $gradingPidFile
