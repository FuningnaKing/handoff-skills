param([Parameter(Mandatory)][string]$NodePath, [switch]$Uninstall)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework

# Keep the Node CLI as the single source of detection, paths and conflict rules.
function Invoke-HandoffCli([string]$Arguments) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $NodePath
    $info.WorkingDirectory = Split-Path -Parent $PSScriptRoot
    $info.Arguments = "bin/handoff-skills.mjs $Arguments --json"
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $process = [Diagnostics.Process]::Start($info)
    try {
        $output = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        if ([string]::IsNullOrWhiteSpace($output)) {
            throw (Localize '无法读取安装信息。请确认压缩包已完整解压，再重新打开安装器。' 'No installer data received. Extract the entire ZIP and reopen setup.')
        }
        $result = ConvertFrom-Json -InputObject $output
        if ($process.ExitCode -ne 0 -or !$result) {
            if ($result.error) { throw $result.error }
            throw 'handoff-skills failed. Extract the entire ZIP and try again.'
        }
        return $result
    } finally {
        $process.Dispose()
    }
}

$chinese = [Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*' -or
           [Globalization.CultureInfo]::CurrentCulture.Name -like 'zh*'
function Localize([string]$Zh, [string]$En) {
    if ($chinese) { return $Zh }
    return $En
}

$window = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'install-windows.xaml')))
$window.MaxHeight = [Windows.SystemParameters]::WorkArea.Height
$window.MaxWidth = [Windows.SystemParameters]::WorkArea.Width
$window.Title = Localize '安装 handoff-skills' 'Install handoff-skills'
$ui = @{}
foreach ($name in 'Heading','Description','Section','Targets','Detected','Clear','Count','Hint','Cancel','Install',
                  'Alert','Problem','Picker','Body','Guide','First','Next','SwitchMode','Review','Summary',
                  'Confirm','SharedWarning','Keep','Package','Backup','BackupInfo','BackupLabel','BackupPath') {
    $ui[$name] = $window.FindName($name)
}
$state = @{ Removing = [bool]$Uninstall; Done = $false; Reviewed = @() }
$ui.Backup.Content = Localize '更新或覆盖前自动备份原文件' 'Back up original files before updating or overwriting'
$ui.BackupLabel.Text = Localize '原文件已备份到以下位置' 'Original files saved to'
$ui.Clear.Content = Localize '清空' 'Clear'
$ui.Cancel.Content = Localize '取消' 'Cancel'
$ui.Confirm.Content = Localize '确认卸载' 'Uninstall'
$ui.Keep.Text = Localize 'AI 客户端、其他技能和项目里的交接单都会保留。' 'Your apps, other skills and project notes will stay in place.'

function Update-Selection {
    if ($state.Blocked) { return }
    $selected = @($boxes | Where-Object { $_.IsEnabled -and $_.IsChecked })
    $count = $selected.Count
    $ui.Count.Text = Localize "已选择 $count 项" "$count selected"
    $ui.Install.IsEnabled = $count -gt 0
    if (!$state.Removing) {
        $actions = @($selected | ForEach-Object { $_.DataContext.Action })
        $ui.Backup.IsEnabled = $selected.DataContext.WillBackup -contains $true
        if ($actions -contains 'overwrite') {
            $ui.Install.Content = Localize '确认覆盖' 'Overwrite'
        } elseif ($actions -contains 'update') {
            $ui.Install.Content = Localize '安装并更新' 'Install and update'
            if ($actions -notcontains 'install') { $ui.Install.Content = Localize '更新' 'Update' }
        } elseif ($actions -contains 'repair') {
            $ui.Install.Content = Localize '修复' 'Repair'
            if ($actions -contains 'install' -or $actions -contains 'reinstall') {
                $ui.Install.Content = Localize '安装并修复' 'Install and repair'
            }
        } elseif ($actions -contains 'reinstall') {
            $ui.Install.Content = Localize '安装并重装' 'Install and reinstall'
            if ($actions -notcontains 'install') { $ui.Install.Content = Localize '重新安装' 'Reinstall' }
        } else {
            $ui.Install.Content = Localize '安装' 'Install'
        }
    }
    $ui.Alert.Visibility = 'Collapsed'
}

$boxes = @()
function Refresh-Report {
    $items = @(Invoke-HandoffCli 'doctor')
    if (!$items.Count -or ($boxes.Count -and ($boxes.Tag | Where-Object { $_ -notin $items.target }))) {
        throw (Localize '安装信息不完整。' 'Incomplete installation report.')
    }
    $state.Report = $items
    $ui.Package.Text = "handoff-skills v$($items[0].packageVersion)"
}
try {
    Refresh-Report
} catch {
    if ($MyInvocation.InvocationName -eq '.') { throw }
    [void][Windows.MessageBox]::Show($_.Exception.Message, $window.Title, 'OK', 'Error')
    exit 1
}
function Set-LocationRow($box, $item) {
    $shared = $item.target -eq 'agents'
    $title = $item.label
    if ($shared) { $title = Localize '共享目录（OpenCode / Codex）' 'Shared folder (OpenCode / Codex)' }
    $ink = '#536479'
    $tint = '#EEF2F7'
    $box.IsEnabled = $true
    if ($state.Removing) {
        $box.IsEnabled = $item.globalUninstall -in 'ready','partial'
        if ($box.IsEnabled) {
            $badge = Localize '可卸载' 'Ready to remove'
            if ($item.globalUninstall -eq 'partial') { $badge = Localize '可卸载残留' 'Partial install' }
            $ink = '#2456B7'
            $tint = '#EAF1FF'
        } elseif ($item.globalUninstall -eq 'absent') {
            $badge = Localize '未安装' 'Not installed'
        } else {
            $badge = Localize '已保护' 'Protected'
            $ink = '#914708'
            $tint = '#FFF2DA'
        }
    } elseif ($item.globalAction -eq 'protected') {
        $box.IsEnabled = $false
        $badge = Localize '无法写入' 'Unavailable'
        $ink = '#914708'
        $tint = '#FFF2DA'
    } elseif ($item.globalAction -eq 'overwrite') {
        $badge = Localize '覆盖' 'Overwrite'
        $ink = '#914708'
        $tint = '#FFF2DA'
    } elseif ($item.globalAction -in 'update','reinstall','repair') {
        $badge = Localize '可更新' 'Update'
        if ($item.globalAction -eq 'repair') { $badge = Localize '可修复' 'Repair' }
        if ($item.globalAction -eq 'reinstall') { $badge = Localize '可重装' 'Reinstall' }
        $ink = '#2456B7'
        $tint = '#EAF1FF'
    } elseif ($shared) {
        $badge = Localize '可选' 'Optional'
    } elseif ($item.detectedGlobal) {
        $badge = Localize '已检测' 'Detected'
        $ink = '#096C52'
        $tint = '#E2F7EE'
    } else {
        $badge = Localize '未检测到' 'Not detected'
    }
    if ($item.globalVersion) {
        $badge = "v$($item.globalVersion) · $badge"
    } elseif ($item.globalUninstall -in 'ready','partial') {
        $badge = (Localize '版本未知' 'Unknown') + " · $badge"
    }
    $box.ToolTip = $item.globalDir
    $box.DataContext = [PSCustomObject]@{
        Name = $title
        Folder = $item.globalDir -replace '^.*\\(?=\.[^\\]+\\(?:config\\)?skills$)', '~\'
        Badge = $badge
        Ink = $ink
        Tint = $tint
        Suggested = !$shared -and $item.detectedGlobal -and $item.globalAction -in 'install','update','reinstall'
        Action = $item.globalAction
        WillBackup = $item.globalWillBackup
        Snapshot = $item.globalSnapshot
    }
    [Windows.Automation.AutomationProperties]::SetName($box, "$title, $badge, $($item.globalDir)")
    $box.IsChecked = !$state.Removing -and $box.DataContext.Suggested
}

# Reuse the controls when switching modes. Put the shared location last.
foreach ($item in @($state.Report | Where-Object target -ne 'agents') + @($state.Report | Where-Object target -eq 'agents')) {
    $box = New-Object Windows.Controls.CheckBox
    $box.Tag = $item.target
    [Windows.Controls.ToolTipService]::SetShowOnDisabled($box, $true)
    $box.Add_Checked({ Update-Selection })
    $box.Add_Unchecked({ Update-Selection })
    $boxes += $box
    [void]$ui.Targets.Children.Add($box)
}

function Show-Picker([switch]$KeepSelection) {
    if ($state.Blocked) { return }
    $state.Reviewed = @()
    $state.Expected = ''
    $ui.Review.Visibility = 'Collapsed'
    $ui.Confirm.Visibility = 'Collapsed'
    $ui.SwitchMode.Visibility = 'Visible'
    $ui.Picker.Visibility = 'Visible'
    if (!$KeepSelection) {
        foreach ($option in $boxes) {
            Set-LocationRow $option ($state.Report | Where-Object target -eq $option.Tag)
        }
    }
    if ($state.Removing) {
        $ui.Backup.Visibility = 'Collapsed'
        $window.Title = Localize '卸载 handoff-skills' 'Uninstall handoff-skills'
        $ui.Heading.Text = Localize '选择从哪里卸载技能' 'Choose where to uninstall'
        $ui.SwitchMode.Content = Localize '切换到安装' 'Install instead'
        $ui.Section.Text = Localize '卸载位置' 'Uninstall locations'
        $ui.Detected.Content = Localize '全选可卸载项' 'Select all available'
        $ui.Detected.IsEnabled = $boxes.IsEnabled -contains $true
        $ui.Description.Text = Localize '只删除勾选位置的 /handoff 和 /pickup 文件夹。旧版和改过的技能也可以卸载。' 'Remove the selected /handoff and /pickup folders, including older or edited copies.'
        if (!$ui.Detected.IsEnabled) {
            $ui.Description.Text = Localize '当前用户下没有可直接卸载的技能。' 'No skills are available to uninstall for this user.'
        }
        $ui.Hint.Text = Localize '下一步可以核对清单。共享目录可能被多个客户端使用。' 'Review your choices before removal. Several apps may use the shared folder.'
        if ($state.Report.globalUninstall -contains 'protected') {
            $ui.Hint.Text = Localize '「已保护」表示路径包含链接、挂载点、特殊文件或无法检查。请检查路径和访问权限。' 'Protected locations contain links, mount points or special files, or could not be checked. Check paths and permissions.'
        }
        $ui.Install.Content = Localize '下一步' 'Next'
    } else {
        $ui.Backup.Visibility = 'Visible'
        $window.Title = Localize '安装 handoff-skills' 'Install handoff-skills'
        $ui.Heading.Text = Localize '选择使用技能的 AI 客户端' 'Choose your AI apps'
        $ui.SwitchMode.Content = Localize '卸载技能' 'Uninstall skills'
        $ui.Section.Text = Localize '安装位置' 'Install locations'
        $ui.Detected.Content = Localize '勾选推荐项' 'Select suggested'
        $ui.Detected.IsEnabled = $boxes.DataContext.Suggested -contains $true
        $ui.Description.Text = Localize '勾选要安装或更新 /handoff 和 /pickup 的位置。旧版可直接更新，无需卸载。' 'Choose where to install or update /handoff and /pickup. You can update in place.'
        $ui.Hint.Text = Localize '只替换技能自带的文件，保留自己添加的文件。改过的版本和共享目录需手动勾选。' 'Only bundled files are replaced. Extra files stay in place. Select edited copies and shared folders manually.'
    }
    Update-Selection
    $ui.Body.ScrollToTop()
}

function Show-Review($selected) {
    $targets = $selected.Tag -join ','
    $preview = Invoke-HandoffCli "uninstall --global --dry-run --targets $targets"
    $lines = foreach ($option in $selected) {
        $entries = @($preview.planned | Where-Object target -eq $option.Tag)
        if (!$entries.Count) { throw (Localize '安装位置已变化，请重新选择。' 'The installation changed. Review the locations again.') }
        $option.DataContext.Name + '   /' + ($entries.skill -join '   /')
    }
    $state.Reviewed = $selected
    $state.Expected = ($preview.planned | ForEach-Object { $_.target + '/' + $_.skill }) -join ','
    $ui.Heading.Text = Localize '确认卸载这些技能？' 'Uninstall these skills?'
    $ui.Description.Text = Localize '点击「确认卸载」会删除下列技能文件夹及其全部内容，包括本地修改和自定义文件。' 'Uninstall deletes the listed skill folders and all contents, including local edits and custom files.'
    $ui.Summary.Text = $lines -join [Environment]::NewLine
    $ui.SharedWarning.Visibility = 'Collapsed'
    if ($selected.Tag -contains 'agents') {
        $ui.SharedWarning.Visibility = 'Visible'
        $ui.SharedWarning.Text = Localize '你选中了共享目录。所有使用它的客户端都会失去这里的技能。' 'Removing the shared copy affects every app that uses it.'
    }
    $ui.Picker.Visibility = 'Collapsed'
    $ui.SwitchMode.Visibility = 'Collapsed'
    $ui.Review.Visibility = 'Visible'
    $ui.Confirm.Visibility = 'Visible'
    $ui.Install.Content = Localize '上一步' 'Back'
    $ui.Body.ScrollToTop()
}

function Complete-Setup($selected, $result) {
    $state.Done = $true
    $ui.Description.Text = (($selected | ForEach-Object { $_.DataContext.Name }) -join ', ') + [Environment]::NewLine
    if ($state.Removing) {
        $ui.Heading.Text = Localize '卸载完成' 'Uninstall complete'
        $ui.Count.Text = Localize "已卸载 $($selected.Count) 项" "$($selected.Count) removed"
        $ui.Description.Text += Localize '交接单已保留。请完全退出并重新打开相关客户端。' 'Your notes are safe. Restart the affected apps.'
    } else {
        $ui.Heading.Text = Localize '安装完成' 'Installation complete'
        $ui.Count.Text = Localize "已就绪 $($selected.Count) 项" "$($selected.Count) ready"
        $ui.Description.Text += Localize '完全退出并重新打开客户端，然后打开你的项目。' 'Restart your apps and open your project.'
        $ui.First.Text = Localize '1. 在原对话里发送，保存当前进度' '1. Save your progress in the current chat'
        $ui.Next.Text = Localize '2. 在同一个项目里新开对话，发送' '2. Start a new chat in the same project and send'
        if ($result.backupDir) {
            $ui.BackupPath.Text = $result.backupDir
            $ui.BackupInfo.Visibility = 'Visible'
        }
        $ui.Guide.Visibility = 'Visible'
    }
    foreach ($key in 'Picker','Review','Cancel','Confirm','SwitchMode') { $ui[$key].Visibility = 'Collapsed' }
    $ui.Install.Content = Localize '完成' 'Done'
    $ui.Install.IsCancel = $true
    $ui.Body.ScrollToTop()
}

$ui.SwitchMode.Add_Click({ $state.Removing = !$state.Removing; Show-Picker })
$ui.Detected.Add_Click({
    foreach ($option in $boxes) {
        $option.IsChecked = $option.IsEnabled -and ($state.Removing -or $option.DataContext.Suggested)
    }
})
$ui.Clear.Add_Click({ foreach ($box in $boxes) { $box.IsChecked = $false } })
$ui.Cancel.Add_Click({ $window.Close() })

function Invoke-Setup([switch]$ConfirmRemoval) {
    if ($state.Blocked) { return }
    if ($state.Done) { $window.Close(); return }
    if ($ConfirmRemoval) {
        if (!$state.Removing -or $ui.Review.Visibility -ne 'Visible') { return }
        $selected = $state.Reviewed
    } elseif ($ui.Review.Visibility -eq 'Visible') {
        Show-Picker -KeepSelection
        return
    } else {
        $selected = @($boxes | Where-Object { $_.IsEnabled -and $_.IsChecked })
    }
    if (!$selected.Count) { return }
    $targets = $selected.Tag -join ','
    $ui.Alert.Visibility = 'Collapsed'
    $ui.Install.IsEnabled = $false
    $ui.Confirm.IsEnabled = $false
    [Windows.Input.Mouse]::OverrideCursor = [Windows.Input.Cursors]::Wait
    try {
        if ($state.Removing) {
            if (!$ConfirmRemoval) { Show-Review $selected; return }
            $result = Invoke-HandoffCli "uninstall --global --targets $targets --expect $($state.Expected)"
            $removed = ($result.removed | ForEach-Object { $_.target + '/' + $_.skill }) -join ','
            if ($removed -ne $state.Expected) {
                throw (Localize '安装位置已变化，请重新核对。' 'Locations changed. Review the list again.')
            }
        } else {
            $expected = ($selected | ForEach-Object { $_.DataContext.Snapshot }) -join ','
            $arguments = "install --global --targets $targets --expect $expected"
            if (!$ui.Backup.IsChecked) { $arguments += ' --no-backup' }
            $result = Invoke-HandoffCli $arguments
            if (($result.installed.target -join ',') -ne $targets) { throw 'Unexpected installation result.' }
        }
        Complete-Setup $selected $result
    } catch {
        $message = $_.Exception.Message
        if ($message -like 'Installation changed*') {
            $message = (Localize '安装位置有变化，请重新核对版本。' 'Review the changed installation before retrying.') + [Environment]::NewLine + $message
        } elseif ($message -like 'Uninstall list changed.*') {
            $message = Localize '卸载清单有变化，未删除任何文件。请重新核对。' 'Nothing was removed. Review the updated list.'
        } elseif ($message -match '^Protected skill: ([^\r\n]+)') {
            $message = (Localize '已停止操作。请检查下列路径、链接、挂载点和访问权限。' 'Setup stopped. Check for links, mounts, special files or missing permissions.') + [Environment]::NewLine + $message
        }
        try {
            Refresh-Report
            Show-Picker
        } catch {
            $state.Blocked = $true
            $state.Expected = ''
            $state.Reviewed = @()
            foreach ($option in $boxes) { $option.IsChecked = $false }
            foreach ($key in 'SwitchMode','Confirm','Targets','Install','Detected','Clear','Backup') {
                $ui[$key].IsEnabled = $false
            }
            $ui.Review.Visibility = $ui.Confirm.Visibility = 'Collapsed'
            $ui.Heading.Text = Localize '无法刷新安装信息' 'Unable to refresh setup'
            $ui.Description.Text = Localize '请关闭并重新打开安装器。' 'Close and reopen setup.'
            $ui.Count.Text = ''
            $message += [Environment]::NewLine + $_.Exception.Message
        }
        $ui.Problem.Text = $message
        $ui.Alert.Visibility = 'Visible'
        $ui.Body.ScrollToBottom()
    } finally {
        [Windows.Input.Mouse]::OverrideCursor = $null
        $ui.Install.IsEnabled = !$state.Blocked -and ($state.Done -or $state.Reviewed.Count -gt 0 -or
            [bool]($boxes | Where-Object { $_.IsEnabled -and $_.IsChecked }))
        $ui.Confirm.IsEnabled = !$state.Blocked -and $state.Reviewed.Count -gt 0
    }
}

$ui.Install.Add_Click({ Invoke-Setup })
$ui.Confirm.Add_Click({ Invoke-Setup -ConfirmRemoval })
Show-Picker
if ($MyInvocation.InvocationName -ne '.') {
    [void]$window.ShowDialog()
}
