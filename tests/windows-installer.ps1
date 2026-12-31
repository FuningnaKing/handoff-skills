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
        Check-Selection 'claude,codex,cursor'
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
        if ($choices.codex.DataContext.Badge -ne (Localize '技能已安装' 'Skills installed')) { throw 'Missing installed status' }
        $choices.claude.IsChecked = $false
        $choices.cursor.IsChecked = $true
        $choices.agents.IsChecked = $true
        Check-Selection 'codex,cursor,agents'
    }
    'retry' {
        Check-Selection 'claude,codex,cursor'
        Click $ui.Install
        $conflict = Join-Path $env:HANDOFF_TEST_HOME '.codex\skills\pickup'
        if ($ui.Alert.Visibility -ne 'Visible' -or !$ui.Problem.Text.Contains($conflict)) {
            throw "Expected conflict at $conflict, got: $($ui.Problem.Text)"
        }
        if (Test-Path -LiteralPath (Join-Path $env:HANDOFF_TEST_HOME '.claude\skills')) { throw 'Partial install' }
        $choices.codex.IsChecked = $false
        Check-Selection 'claude,cursor'
        if ($ui.Alert.Visibility -eq 'Visible') { throw 'Error was not cleared' }
    }
    default { throw 'Missing installer test action' }
}

Click $ui.Install
if ($ui.Guide.Visibility -ne 'Visible' -or $ui.Picker.Visibility -ne 'Collapsed') {
    throw "Expected the completion guide, got: $($ui.Problem.Text)"
}
Click $ui.Install
