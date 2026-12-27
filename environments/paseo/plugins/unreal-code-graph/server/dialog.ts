/** Local Windows approval surface. Only metadata travels over the private parent process pipe. */
export const DIALOG = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Console]::InputEncoding)
$context = $reader.ReadLine() | ConvertFrom-Json
$form = New-Object Windows.Forms.Form
$form.Text = 'Paseo · Code Graph'
$form.Font = New-Object Drawing.Font('Yu Gothic UI',10)
$form.ClientSize = New-Object Drawing.Size(720,570)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
function New-Field($kind,$text,$left,$top,$width,$height=30) {
  $field = New-Object "Windows.Forms.$kind"
  $field.SetBounds($left,$top,$width,$height)
  $field.Text = $text
  if ($kind -eq 'Label') { $field.UseMnemonic = $false }
  $form.Controls.Add($field)
  return $field
}
$null = New-Field Label 'デーモンとワークスペースを確認してください。心当たりがない場合は閉じてください。' 16 10 690
$identity = New-Field TextBox ($context.daemon + ' / ' + $context.workspace) 16 40 688
$identity.ReadOnly = $true
$directory = New-Field TextBox $context.root 16 72 688
$directory.ReadOnly = $true
$null = New-Field Label '登録先' 16 115 110
$entries = New-Field ComboBox '' 130 110 415
$entries.DropDownStyle = 'DropDownList'
$null = $entries.Items.Add('＋ 新しい登録')
foreach ($entry in $context.local) { $null = $entries.Items.Add($entry.label) }
$remove = New-Field Button '登録を解除' 555 108 149
$null = New-Field Label 'ツールの bin' 16 158 110
$folder = New-Field TextBox '' 130 154 415
$browse = New-Field Button 'ucg.exe を選択' 555 151 149
$null = New-Field Label '索引 DB' 16 198 110
$database = New-Field TextBox '' 130 194 415
$open = New-Field Button '既存' 555 191 70
$create = New-Field Button '新規' 634 191 70
$trust = New-Field CheckBox 'このインストール先と DB を信頼し、ツールの実行を許可する' 16 230 530
$test = New-Field Button '接続テスト' 555 230 149
$null = New-Field Label 'ラベル' 16 280 110
$labels = New-Field ComboBox '' 130 275 415
$engine = New-Field TextBox '' 16 315 688
$engine.ReadOnly = $true
$engineConsent = New-Field CheckBox '上記エンジンのソースも公開する' 16 346 688
$readers = New-Field CheckBox 'このデーモンの認証済みクライアント全員に索引とソースの閲覧を許可する' 16 380 688
$updates = New-Field CheckBox '認証済みクライアント全員に索引の更新も許可する' 16 414 688
$status = New-Field Label '' 16 452 688 54
$save = New-Field Button '登録して開く' 365 520 190 36
$cancel = New-Field Button 'キャンセル' 565 520 139 36
$cancel.DialogResult = 'Cancel'
$form.CancelButton = $cancel
function Reset-Probe {
  $save.Enabled = $false
  $trust.Checked = $readers.Checked = $engineConsent.Checked = $false
  $engine.Text = ''
  $labels.Items.Clear()
  $labels.Text = ''
  $script:isNew = $false
  $status.Text = 'ツールと DB を選択して接続テストを実行してください。'
}
$folder.add_TextChanged({ Reset-Probe })
$database.add_TextChanged({ Reset-Probe })
$entries.add_SelectedIndexChanged({
  $remove.Enabled = $entries.SelectedIndex -gt 0
  $item = $null
  if ($remove.Enabled) { $item = $context.local[$entries.SelectedIndex - 1] }
  $folder.Text = $item.bin
  $database.Text = $item.database
  $updates.Checked = [bool]$item.allowIndex
  Reset-Probe
})
$entries.SelectedIndex = 0
$browse.add_Click({
  $picker = New-Object Windows.Forms.OpenFileDialog
  $picker.Filter = 'UnrealCodeGraph|ucg.exe'
  if ($picker.ShowDialog($form) -eq 'OK') { $folder.Text = [IO.Path]::GetDirectoryName($picker.FileName) }
})
$open.add_Click({
  $picker = New-Object Windows.Forms.OpenFileDialog
  $picker.Filter = 'Index|*.db;*.sqlite;*.sqlite3|All|*.*'
  if ($picker.ShowDialog($form) -eq 'OK') {
    $database.Text = $picker.FileName
    Reset-Probe
  }
})
$create.add_Click({
  $picker = New-Object Windows.Forms.SaveFileDialog
  $picker.Filter = 'Index|*.db'
  if ($picker.ShowDialog($form) -eq 'OK') {
    $database.Text = $picker.FileName
    Reset-Probe
    $script:isNew = $true
    $status.Text = '新規 DB です。接続テスト後にラベルを入力してください。'
  }
})
$labels.add_SelectedIndexChanged({
  $engineConsent.Checked = $false
  $engine.Text = ''
  if ($labels.SelectedIndex -ge 0) {
    $row = $script:rows[$labels.SelectedIndex]
    if ($row.engineLabel) { $engine.Text = $row.engineLabel + ' · ' + $row.engineRoot }
  }
  $engineConsent.Enabled = $engine.Text.Length -gt 0
})
function Invoke-Registration($action) {
  $previous = ''
  if ($entries.SelectedIndex -gt 0) { $previous = $entries.Text }
  $row = $null
  if (!$script:isNew -and $labels.SelectedIndex -ge 0) { $row = $script:rows[$labels.SelectedIndex] }
  if ($action -ne 'remove' -and !$trust.Checked) {
    $status.Text = '信頼できるツールと DB であることを確認してください。'
    return
  }
  if ($action -eq 'save' -and (!$readers.Checked -or ($row.engineLabel -and !$engineConsent.Checked))) {
    $status.Text = '公開する範囲を確認し、閲覧を許可してください。'
    return
  }
  $request = @{
    action=$action; previous=$previous; bin=$folder.Text; database=$database.Text
    create=$script:isNew; readers=$readers.Checked; updates=$updates.Checked; label=$labels.Text
    engineLabel=[string]$row.engineLabel; engineRoot=[string]$row.engineRoot
  }
  $status.Text = '処理中です。新規索引の作成には時間がかかる場合があります。'
  $form.Refresh()
  [Console]::WriteLine(($request | ConvertTo-Json -Compress))
  $form.Enabled = $false
  $pending = $reader.ReadLineAsync()
  while (!$pending.Wait(75)) { [Windows.Forms.Application]::DoEvents() }
  $form.Enabled = $true
  $response = $pending.Result
  if (!$response) { $form.Close(); return }
  $result = $response | ConvertFrom-Json
  if ($result.error) {
    $status.Text = '処理できません。埋め込み対応版、DB の場所、ラベルの重複、登録内容を確認してください。'
    return
  }
  $labels.Items.Clear()
  $script:rows = $result.rows
  if ($script:isNew) {
    $labels.DropDownStyle = 'DropDown'
    $labels.Text = ''
    $save.Text = '索引を作成して登録'
    $status.Text = '新しいラベルを入力してください。登録時にこの作業ツリーを索引化します。'
  } else {
    $labels.DropDownStyle = 'DropDownList'
    foreach ($item in $script:rows) { $null = $labels.Items.Add($item.label) }
    if (!$labels.Items.Count) { $status.Text = 'この作業ツリーに一致する索引がありません。'; return }
    $labels.SelectedIndex = 0
    if ($labels.Items.Contains($previous)) { $labels.SelectedItem = $previous }
    $save.Text = '登録して開く'
    $status.Text = '接続できました。ラベルと公開範囲を確認してください。'
  }
  $save.Enabled = $true
}
$test.add_Click({ Invoke-Registration 'test' })
$save.add_Click({ Invoke-Registration 'save' })
$remove.add_Click({
  if ([Windows.Forms.MessageBox]::Show($form,'この登録を解除します。DB は残ります。','Code Graph','OKCancel') -eq 'OK') {
    Invoke-Registration 'remove'
  }
})
# Consume the inherited SW_HIDE before showing the actual modal window.
$form.Show()
$form.Hide()
[void]$form.ShowDialog()
$form.Dispose()
`;
