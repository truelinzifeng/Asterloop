$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
$out = Get-Item -LiteralPath $env:ASTERLOOP_CAPTURE_DIR
function Assert-PrivateFolder($dir) {
    while ($null -ne $dir) {
        if (($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Test-Path -LiteralPath (Join-Path $dir.FullName ".stfolder")) -or
            (Test-Path -LiteralPath (Join-Path $dir.FullName ".stignore"))) {
            throw "请使用同步目录外的普通本机文件夹。"
        }
        $dir = $dir.Parent
    }
}
try {
    Assert-PrivateFolder $out
    $tool = Join-Path $out.FullName 'Chaldea\start.cmd'
    if (Test-Path -LiteralPath $tool -PathType Leaf) {
        Assert-PrivateFolder (Get-Item -LiteralPath (Split-Path $tool))
        if ((Get-Item -LiteralPath $tool).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Invalid tool" }
        $yes = [Windows.Forms.MessageBox]::Show("启动你安装的本地工具？`n$tool`n请将 MuMu 12 的 toplogin 导出到此窗口打开的文件夹。", "Asterloop", "YesNo")
        if ($yes -eq "Yes") { Start-Process -FilePath $tool -WorkingDirectory (Split-Path $tool) }
    }
    Start-Process -FilePath explorer.exe -ArgumentList ('"' + $out.FullName + '"')
    $choose = [Windows.Forms.MessageBox]::Show("请用本机 Chaldea / MuMu 12 工具导出 toplogin。若未安装，可将可信工具整套放入输出目录下的 Chaldea 文件夹（入口 start.cmd），或在星回中另选程序。`n`n已导出到当前目录时，直接回到星回导入最新文件。是否从其他本机目录选择已有文件？", "星回 · toplogin", "YesNo")
    if ($choose -ne "Yes") { exit 0 }
    $pick = New-Object Windows.Forms.OpenFileDialog
    $pick.Filter = "toplogin|toplogin*;*.json;*.txt;*.toplogin"
    if ($pick.ShowDialog() -ne "OK") { exit 0 }
    $file = Get-Item -LiteralPath $pick.FileName
    if ($file.Length -gt 64MB -or $file.Length -eq 0 -or $file.FullName.StartsWith('\\') -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "请选择有效的本机文件。" }
    Assert-PrivateFolder $file.Directory
    if ($file.DirectoryName -ne $out.FullName) {
        $dest = Join-Path $out.FullName ("toplogin-" + [Guid]::NewGuid().ToString("N") + ".json")
        try {
            [IO.File]::Copy($file.FullName, $dest, $false)
            [IO.File]::SetLastWriteTimeUtc($dest,[DateTime]::UtcNow)
        } catch { if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest }; throw }
    }
    [Windows.Forms.MessageBox]::Show("请回到星回导入最新文件。","星回") | Out-Null
} catch {
    [Windows.Forms.MessageBox]::Show("启动或收取失败，请检查工具位置和本地目录。","星回") | Out-Null
    exit 1
}
