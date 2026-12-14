# Sets up this Windows PC to make the Watch feed's subtitles (GitHub finds the videos; YouTube
# won't give their audio to GitHub's machines). It:
#   - keeps its own copy of the app's code in %LOCALAPPDATA%\DargosJuWatch (so your own working
#     folder is never touched) and updates it before every run;
#   - installs the Python packages, plus the NVIDIA ones when there's an NVIDIA GPU;
#   - adds a scheduled task, "Dargos Ju Watch feed", that runs every hour while the PC is on and
#     plugged in, for up to 50 minutes, at low priority.
#
#   powershell -ExecutionPolicy Bypass -File scripts\watch\setup-windows.ps1
#
# Needs git (signed in to GitHub, able to push to the repository), Node 22+ and Python 3.10+.
# Output of each run: %LOCALAPPDATA%\DargosJuWatch\watch.log
# To remove it: Unregister-ScheduledTask -TaskName "Dargos Ju Watch feed" -Confirm:$false

$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'DargosJuWatch'
$code = Join-Path $base 'code'
$log = Join-Path $base 'watch.log'

foreach ($tool in 'git', 'node', 'npm', 'python') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed or not on the PATH." }
}
New-Item -ItemType Directory -Force -Path $base | Out-Null

if (Test-Path (Join-Path $code '.git')) {
  git -C $code pull -q --ff-only origin main
} else {
  git clone -q --branch main https://github.com/ZDargos/Dargos-Ju.git $code
}
Push-Location $code
npm ci --no-audit --no-fund
Pop-Location

Write-Host 'Installing Python packages (faster-whisper, yt-dlp, OpenCC)...'
python -m pip install --upgrade -r "$code\scripts\watch\requirements.txt"
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  Write-Host 'NVIDIA GPU found: installing CUDA libraries for Whisper...'
  python -m pip install --upgrade -r "$code\scripts\watch\requirements-gpu.txt"
}

$node = (Get-Command node).Source
$run = "cd /d `"$code`" && git pull -q --ff-only origin main & `"$node`" scripts\watch\run-local.ts --minutes 50 >> `"$log`" 2>&1"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $run" -WorkingDirectory $code
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 58) -Priority 7
Register-ScheduledTask -TaskName 'Dargos Ju Watch feed' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Makes subtitles for the Dargos Ju Watch feed (scripts/watch/run-local.ts).' -Force | Out-Null

Write-Host "Done. The first run starts in about a minute; its output goes to $log"
