param([string]$Config,[switch]$Uninstall)
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'ComplyOS'
if($Uninstall){
 Unregister-ScheduledTask -TaskName ComplyOSCollector -Confirm:$false
 Unregister-ScheduledTask -TaskName ComplyOSContentScan -Confirm:$false -ErrorAction SilentlyContinue
 Remove-Item -LiteralPath (Join-Path $base 'windows.ps1')
 Remove-Item -LiteralPath (Join-Path $base 'content_scan.py') -ErrorAction SilentlyContinue
 return
}
if(!$Config){throw 'Supply the per-device enrollment JSON with -Config'}
New-Item -Force -ItemType Directory $base | Out-Null
Copy-Item "$PSScriptRoot/windows.ps1" "$base/windows.ps1" -Force
Copy-Item $Config "$base/device.json" -Force
$argsText='-NoProfile -File "{0}\windows.ps1" -Config "{0}\device.json" -OutputPath "{0}\latest.bundle"' -f $base
$action=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argsText
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName ComplyOSCollector -Action $action -Trigger $trigger -Force | Out-Null
Start-ScheduledTask -TaskName ComplyOSCollector

# Optional daily data discovery when IT listed folders under content_scan.roots and Python 3 is installed.
$device=Get-Content -Raw "$base/device.json" | ConvertFrom-Json
$python=(Get-Command python -ErrorAction SilentlyContinue).Source
if($device.content_scan -and $python){
 Copy-Item "$PSScriptRoot/content_scan.py" "$base/content_scan.py" -Force
 $scanArgs='"{0}\content_scan.py" "{0}\device.json" "{0}\content.bundle"' -f $base
 $scanAction=New-ScheduledTaskAction -Execute $python -Argument $scanArgs
 $scanTrigger=New-ScheduledTaskTrigger -Daily -At 12:30pm -RandomDelay (New-TimeSpan -Hours 2)
 $settings=New-ScheduledTaskSettingsSet -Priority 7 -StartWhenAvailable
 Register-ScheduledTask -TaskName ComplyOSContentScan -Action $scanAction -Trigger $scanTrigger -Settings $settings -Force | Out-Null
}elseif($device.content_scan){
 Write-Warning 'content_scan is configured but Python 3 was not found; data discovery is not installed.'
}
