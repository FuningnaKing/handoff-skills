# Used only in a temporary copy of the ZIP layout by handoff.test.mjs.
param([Parameter(Mandatory)][string]$NodePath)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'actual-installer.ps1') -NodePath $NodePath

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
