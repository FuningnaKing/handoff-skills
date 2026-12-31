# Used only in a temporary copy of the ZIP layout by handoff.test.mjs.
param([Parameter(Mandatory)][string]$NodePath, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'actual-installer.ps1') -NodePath $NodePath -Uninstall:$Uninstall

function Click($button) {
    $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}

function Check-Selection([string]$expected) {
    $actual = @($boxes | Where-Object IsChecked)
    if (($actual.Tag -join ',') -ne $expected -or $ui.Install.IsEnabled -ne [bool]$expected) {
        throw "Expected [$expected], got [$($actual.Tag)] with install enabled: $($ui.Install.IsEnabled)"
    }
}

$choices = @{}
foreach ($option in $boxes) {
    if (!$option.ToolTip.StartsWith($env:HANDOFF_TEST_HOME + '\')) { throw 'Home directory not isolated' }
    $choices[$option.Tag] = $option
}
if ($choices.Count -ne 6) { throw 'Expected all supported locations' }

switch ($env:HANDOFF_TEST_ACTION) {
    'empty' {
        Check-Selection ''
        if (!$Uninstall -or $ui.Detected.IsEnabled -or ($boxes | Where-Object IsEnabled)) { throw 'Expected empty uninstall view' }
        Click $ui.Install
        if ($ui.Review.Visibility -eq 'Visible') { throw 'Empty selection reached confirmation' }
        Click $ui.Cancel
        return
    }
    'switch' {
        Click $ui.SwitchMode
        Check-Selection ''
        if (!$choices.codex.IsEnabled) { throw 'Modified skills must be selectable' }
        Click $ui.Detected
        Check-Selection 'claude,codex,cursor,agents'
        Click $ui.Clear
        Check-Selection ''
        Click $ui.SwitchMode
        Check-Selection 'claude,cursor'
        Click $ui.SwitchMode
        Check-Selection ''
        $choices.codex.IsChecked = $true
        Click $ui.Install
        if ($ui.Review.Visibility -ne 'Visible') { throw 'Missing review before removal' }
        if (!$ui.Description.Text.Contains((Localize '自定义文件' 'custom files'))) { throw 'Missing folder removal warning' }
        Click $ui.Cancel
        return
    }
    'changed' {
        $choices.claude.IsChecked = $true
        Click $ui.Install
        if (!$ui.Summary.Text.Contains('/handoff') -or $ui.Summary.Text.Contains('/pickup')) { throw 'Incorrect partial review' }
        [void](Invoke-HandoffCli 'install --global --no-overwrite --targets claude')
        Click $ui.Confirm
        if ($state.Done -or $ui.Alert.Visibility -ne 'Visible') { throw 'Removed skills outside the review' }
        Check-Selection ''
        if ($state.Expected -or $state.Reviewed.Count -or $ui.Review.Visibility -eq 'Visible') { throw 'Stale review' }
        if ($choices.claude.DataContext.Badge.Contains((Localize '残留' 'Partial'))) { throw 'Stale location status' }
        Click $ui.Confirm
        if ($state.Done) { throw 'Reused invalid confirmation' }
        Click $ui.Cancel
        return
    }
    { $_ -in 'locked','refresh-failed' } {
        $choices.claude.IsChecked = $true
        $choices.codex.IsChecked = $true
        Click $ui.Install
        $file = Join-Path $choices.codex.ToolTip 'pickup\scripts\handoff.mjs'
        $lock = [IO.File]::Open($file, 'Open', 'Read', 'Read')
        if ($_ -eq 'refresh-failed') {
            $originalCli = ${function:Invoke-HandoffCli}
            function Invoke-HandoffCli([string]$Arguments) {
                if ($Arguments -eq 'doctor') { throw 'Simulated refresh failure' }
                & $originalCli $Arguments
            }
        }
        try { Click $ui.Confirm } finally { $lock.Dispose() }
        if ($state.Done -or $ui.Alert.Visibility -ne 'Visible' -or $state.Expected -or $state.Reviewed.Count) { throw 'Expected failed removal with reset review' }
        Check-Selection ''
        if ($env:HANDOFF_TEST_ACTION -eq 'locked') {
            if (!$choices.claude.IsEnabled -or !$choices.codex.IsEnabled) { throw 'Rollback not reflected' }
            $choices.claude.IsChecked = $true
            Click $ui.Install
            if ($ui.Review.Visibility -ne 'Visible' -or !$ui.Confirm.IsEnabled) { throw 'Cannot retry' }
        } elseif ($ui.SwitchMode.IsEnabled -or $ui.Confirm.IsEnabled -or $ui.Targets.IsEnabled) {
            throw 'Failed refresh allowed stale operations'
        }
        Click $ui.Cancel
        return
    }
    { $_ -in 'remove-one','remove-rest' } {
        Check-Selection ''
        if (!$Uninstall -or !$choices.codex.IsEnabled -or $choices.copilot.IsEnabled) { throw 'Incorrect available locations' }
        if ($_ -eq 'remove-one') {
            $choices.claude.IsChecked = $true
            Check-Selection 'claude'
        } else {
            Click $ui.Detected
            Check-Selection 'codex,cursor,agents'
        }
        Click $ui.Install
        if ($ui.Review.Visibility -ne 'Visible' -or $ui.Picker.Visibility -eq 'Visible') { throw 'Missing review' }
        if (($ui.SharedWarning.Visibility -eq 'Visible') -ne [bool]$choices.agents.IsChecked) { throw 'Incorrect shared folder warning' }
        foreach ($option in ($boxes | Where-Object IsChecked)) {
            if (!$ui.Summary.Text.Contains($option.DataContext.Name)) { throw 'Missing app name in review' }
            if (!(Test-Path -LiteralPath (Join-Path $option.ToolTip 'pickup\SKILL.md'))) { throw 'Removed before confirmation' }
        }
        Click $ui.Install
        if ($ui.Picker.Visibility -ne 'Visible') { throw 'Expected back to selection' }
        Click $ui.Install
        Click $ui.Confirm
        if ($ui.Heading.Text -ne (Localize '卸载完成' 'Uninstall complete')) { throw "Uninstall failed: $($ui.Problem.Text)" }
        Click $ui.Install
        return
    }
    'cancel' {
        Check-Selection ''
        if ($ui.Detected.IsEnabled) { throw 'Expected manual selection when no clients are found' }
        $choices.cursor.IsChecked = $true
        Check-Selection 'cursor'
        Click $ui.Cancel
        return
    }
    'single' {
        Check-Selection 'claude,codex'
        Click $ui.Clear
        Check-Selection ''
        # Even a programmatic click on a disabled button must never trigger auto-detection.
        Click $ui.Install
        if ($ui.Guide.Visibility -eq 'Visible') { throw 'Installed without a selection' }
        Click $ui.Detected
        Check-Selection 'claude,codex'
        $choices.claude.IsChecked = $false
        Check-Selection 'codex'
    }
    'multiple' {
        Check-Selection 'claude,codex'
        if (!$ui.Package.Text.Contains($state.Report[0].packageVersion)) { throw 'Missing package version' }
        if (!$choices.codex.DataContext.Badge.Contains($state.Report[0].packageVersion)) { throw 'Missing installed version' }
        if (!$ui.Backup.IsChecked) { throw 'Backups must default to enabled' }
        $choices.claude.IsChecked = $false
        $choices.cursor.IsChecked = $true
        $choices.agents.IsChecked = $true
        Check-Selection 'codex,cursor,agents'
    }
    'edit-after-open' {
        Check-Selection 'claude,codex,cursor'
        $path = Join-Path $choices.codex.ToolTip 'pickup\SKILL.md'
        [IO.File]::WriteAllText($path, 'edited while open')
        Click $ui.Install
        if ($state.Done -or $ui.Alert.Visibility -ne 'Visible') { throw 'Changed files must be reviewed' }
        if ($choices.codex.IsChecked -or $choices.codex.DataContext.Action -ne 'overwrite') { throw 'Stale install status' }
        Click $ui.Cancel
        return
    }
    'repair' {
        Click $ui.Clear
        $choices.codex.IsChecked = $true
        if ($ui.Install.Content -ne (Localize '修复' 'Repair') -or $ui.Backup.IsEnabled) { throw 'Incorrect repair action' }
    }
    { $_ -in 'overwrite','no-backup' } {
        Check-Selection 'claude,cursor'
        Click $ui.Detected
        Check-Selection 'claude,cursor'
        $choices.codex.IsChecked = $true
        if (!$ui.Install.Content.Contains((Localize '覆盖' 'Overwrite'))) { throw 'Expected overwrite warning' }
        if (!$ui.Backup.IsChecked -or !$ui.Backup.IsEnabled) { throw 'Missing backup option' }
        if ($_ -eq 'no-backup') { $ui.Backup.IsChecked = $false }
    }
    default { throw 'Missing installer test action' }
}

Click $ui.Install
if ($env:HANDOFF_TEST_ACTION -eq 'no-backup' -and $ui.BackupInfo.Visibility -eq 'Visible') {
    throw 'Unexpected backup'
}
if ($env:HANDOFF_TEST_ACTION -eq 'overwrite' -and !$ui.BackupPath.Text.Contains('.handoff-skills-backups')) {
    throw "Backup path missing: $($ui.Problem.Text)"
}
if ($ui.Guide.Visibility -ne 'Visible' -or $ui.Picker.Visibility -ne 'Collapsed') {
    throw "Expected the completion guide, got: $($ui.Problem.Text)"
}
Click $ui.Install
