# Restart the TestManager-MainServer scheduled task safely:
# 1) stop the task (its cmd wrapper exits; the node child may detach and survive)
# 2) kill stale dist/index.js node instances (an orphan holds the SQLite lock and
#    freezes the fresh instance's first write - 2026-09-21 outage)
# 3) start the task again
Stop-ScheduledTask -TaskName TestManager-MainServer -ErrorAction SilentlyContinue
Start-Sleep 2
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'dist[/\\]index\.js' } |
    ForEach-Object {
        Write-Host ("killing stale server pid=" + $_.ProcessId)
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
Start-Sleep 1
Start-ScheduledTask -TaskName TestManager-MainServer
Start-Sleep 3
Write-Host ("task state: " + (Get-ScheduledTask -TaskName TestManager-MainServer).State)
