param([Parameter(Mandatory)][string]$NodePath)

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
                  'Alert','Problem','Picker','Body','Guide','First','Next') {
    $ui[$name] = $window.FindName($name)
}
$ui.Heading.Text = Localize '选择使用技能的 AI 客户端' 'Choose your AI apps'
$ui.Description.Text = Localize '为选中的客户端添加 /handoff 和 /pickup，换个对话也能接着做。' 'Add /handoff and /pickup to continue your work in a new chat.'
$ui.Section.Text = Localize '安装位置' 'Install locations'
$ui.Detected.Content = Localize '勾选已检测项' 'Select detected'
$ui.Clear.Content = Localize '清空' 'Clear'
$ui.Hint.Text = Localize '只安装到勾选的位置。取消勾选不会卸载已有技能。' 'Only checked locations will be used. Unchecking never uninstalls skills.'
$ui.Cancel.Content = Localize '取消' 'Cancel'
$ui.Install.Content = Localize '安装' 'Install'

function Update-Selection {
    $count = @($boxes | Where-Object IsChecked).Count
    $ui.Count.Text = Localize "已选择 $count 项" "$count selected"
    $ui.Install.IsEnabled = $count -gt 0
    $ui.Alert.Visibility = 'Collapsed'
}

$boxes = @()
try {
    $report = @(Invoke-HandoffCli 'doctor')
} catch {
    if ($MyInvocation.InvocationName -eq '.') { throw }
    [void][Windows.MessageBox]::Show($_.Exception.Message, $window.Title, 'OK', 'Error')
    exit 1
}
# Put the shared location last. Its presence does not imply a specific app is installed.
foreach ($item in @($report | Where-Object target -ne 'agents') + @($report | Where-Object target -eq 'agents')) {
    $shared = $item.target -eq 'agents'
    $title = $item.label
    if ($shared) { $title = Localize '共享目录（OpenCode / Codex）' 'Shared folder (OpenCode / Codex)' }
    $ink = '#536479'
    $tint = '#EEF2F7'
    if ($item.globalInstalled) {
        $badge = Localize '技能已安装' 'Skills installed'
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
    $box = New-Object Windows.Controls.CheckBox
    $box.Tag = $item.target
    $box.ToolTip = $item.globalDir
    $box.DataContext = [PSCustomObject]@{
        Name = $title
        Folder = $item.globalDir -replace '^.*\\(?=\.[^\\]+\\(?:config\\)?skills$)', '~\'
        Badge = $badge
        Ink = $ink
        Tint = $tint
        Suggested = !$shared -and $item.detectedGlobal
    }
    [Windows.Automation.AutomationProperties]::SetName($box, "$title, $badge, $($item.globalDir)")
    $box.IsChecked = $box.DataContext.Suggested
    $box.Add_Checked({ Update-Selection })
    $box.Add_Unchecked({ Update-Selection })
    $boxes += $box
    [void]$ui.Targets.Children.Add($box)
}

$ui.Detected.IsEnabled = $boxes.DataContext.Suggested -contains $true
if (!$ui.Detected.IsEnabled) {
    $ui.Description.Text = Localize '没有检测到客户端。请手动勾选你使用的客户端，添加 /handoff 和 /pickup。' 'No apps detected. Select the apps you use to add /handoff and /pickup.'
}
$ui.Detected.Add_Click({ foreach ($box in $boxes) { $box.IsChecked = $box.DataContext.Suggested } })
$ui.Clear.Add_Click({ foreach ($box in $boxes) { $box.IsChecked = $false } })
$ui.Cancel.Add_Click({ $window.Close() })
$ui.Install.Add_Click({
    if ($ui.Guide.Visibility -eq 'Visible') { $window.Close(); return }

    # Empty --targets would mean automatic installation in the CLI.
    $selected = @($boxes | Where-Object IsChecked)
    if (!$selected.Count) { return }
    $targets = $selected.Tag -join ','
    $ui.Install.IsEnabled = $false
    [Windows.Input.Mouse]::OverrideCursor = [Windows.Input.Cursors]::Wait
    try {
        $result = Invoke-HandoffCli "install --global --no-overwrite --targets $targets"
        if (($result.installed.target -join ',') -ne $targets) { throw 'Unexpected installation result.' }
        $ui.Heading.Text = Localize '安装完成' 'Installation complete'
        $ui.Count.Text = Localize "已就绪 $($selected.Count) 项" "$($selected.Count) ready"
        $ui.Description.Text = (($selected | ForEach-Object { $_.DataContext.Name }) -join ', ') +
            [Environment]::NewLine + (Localize '完全退出并重新打开客户端，然后打开你的项目。' 'Restart your apps and open your project.')
        $ui.First.Text = Localize '1. 在原对话里发送，保存当前进度' '1. Save your progress in the current chat'
        $ui.Next.Text = Localize '2. 在同一个项目里新开对话，发送' '2. Start a new chat in the same project and send'
        $ui.Picker.Visibility = 'Collapsed'
        $ui.Cancel.Visibility = 'Collapsed'
        $ui.Guide.Visibility = 'Visible'
        $ui.Install.Content = Localize '完成' 'Done'
        $ui.Install.IsCancel = $true
        $ui.Body.ScrollToTop()
    } catch {
        $message = $_.Exception.Message
        if ($message -match '^Existing skill differs: ([^\r\n]+)') {
            $path = $Matches[1]
            $message = (Localize '已有不同版本，未写入任何文件。请取消勾选对应位置，或将下列文件夹移到别处备份后重试。' 'A different version exists. Nothing was written. Uncheck this location or move this folder to a backup location and retry.') +
                [Environment]::NewLine + $path
        }
        $ui.Problem.Text = $message
        $ui.Alert.Visibility = 'Visible'
        $ui.Body.ScrollToBottom()
    } finally {
        [Windows.Input.Mouse]::OverrideCursor = $null
        $ui.Install.IsEnabled = $true
    }
})

Update-Selection
if ($MyInvocation.InvocationName -ne '.') {
    [void]$window.ShowDialog()
}
