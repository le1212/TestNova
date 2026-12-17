# Register TestManager-MainServer to run silently:
# LogonType S4U = run whether the user is logged on or not, in session 0, so the
# recurring 10-minute trigger never flashes a cmd window on the desktop.
# Run elevated. Requires elevation; safe to re-run (Force replaces the task).
$action = New-ScheduledTaskAction -Execute 'C:\Windows\system32\cmd.exe' -Argument '/c "<部署目录>\start_server.cmd"' -WorkingDirectory '<部署目录>'
$trigger = (Get-ScheduledTask -TaskName TestManager-MainServer -ErrorAction SilentlyContinue).Triggers[0]
if (-not $trigger) {
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
}
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName TestManager-MainServer -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName TestManager-MainServer
Write-Host ("registered: LogonType=" + (Get-ScheduledTask -TaskName TestManager-MainServer).Principal.LogonType + ", state=" + (Get-ScheduledTask -TaskName TestManager-MainServer).State)
