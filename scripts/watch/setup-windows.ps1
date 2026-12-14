# Sets up this Windows PC to grow the Watch feed: installs the Python packages and adds a
# scheduled task that runs scripts/watch/run-local.ts every 3 hours while the PC is on (and soon
# after it's switched on, if a run was missed). Run from the repository folder:
#
#   powershell -ExecutionPolicy Bypass -File scripts\watch\setup-windows.ps1
#
# Needs git, Node 22+ and Python 3.10+ on the PATH. To remove the task later:
#   Unregister-ScheduledTask -TaskName "Dargos Ju Watch feed" -Confirm:$false

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path

foreach ($tool in 'git', 'node', 'python') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed or not on the PATH." }
}

Write-Host 'Installing Python packages (faster-whisper, yt-dlp, OpenCC)...'
python -m pip install --upgrade -r "$repo\scripts\watch\requirements.txt"

$node = (Get-Command node).Source
$log = "$repo\.watch-data.log"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -WorkingDirectory $repo `
  -Argument "/c `"`"$node`" scripts\watch\run-local.ts --minutes 150 >> `"$log`" 2>&1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) `
  -RepetitionInterval (New-TimeSpan -Hours 3) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 3) -Priority 7
Register-ScheduledTask -TaskName 'Dargos Ju Watch feed' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Adds Chinese Shorts with subtitles to the Dargos Ju Watch feed (scripts/watch/run-local.ts).' -Force | Out-Null

Write-Host "Done. The first run starts in 2 minutes; its output goes to $log"
