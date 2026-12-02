# Windows: start the robot and the server at logon as scheduled tasks (run once, in an elevated PowerShell).
# Adjust the two folders. Each task restarts trunkguard if it ever exits.
$live   = 'C:\apps\myapp'          # checkout on the release branch
$accept = 'C:\apps\myapp-accept'   # separate checkout for the robot

foreach ($t in @(@{ Name = 'trunkguard-serve'; Dir = $live;   Cmd = 'serve' },
                 @{ Name = 'trunkguard-robot'; Dir = $accept; Cmd = 'robot' })) {
  $action   = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c npx --yes trunkguard $($t.Cmd)" -WorkingDirectory $t.Dir
  $trigger  = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit 0
  Register-ScheduledTask -TaskName $t.Name -Action $action -Trigger $trigger -Settings $settings -Force
}
