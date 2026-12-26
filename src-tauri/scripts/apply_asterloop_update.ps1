param(
  [int]$ParentPid,
  [string]$AppDir,
  [string]$ZipPath,
  [string]$ExpectedExeSha,
  [string]$TargetVersion,
  [string]$WorkRoot,
  [string]$StagedFile,
  [string]$ResultFile,
  [int]$Relaunch,
  [int]$WaitIterations = 60,
  [string]$RelaunchExe = ''
)
$ErrorActionPreference = 'Stop'
$lockFile = Join-Path $WorkRoot '.apply.lock'
$preserved = @('config','debug','logs','cache','history','.stfolder','.stignore','.stversions','.ds_store')

function Write-Result([string]$status, [string]$msg) {
  $parent = Split-Path -Path $ResultFile -Parent
  if ($parent -and -not (Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  @{ status = $status; version = $TargetVersion; message = $msg; timestamp = (Get-Date).ToString('o') } |
    ConvertTo-Json | Set-Content -Path $ResultFile -Encoding UTF8
}

# 1. 等待主进程彻底退出释放文件句柄；超时仍在运行则安全中止，不替换任何文件
$parentExited = $false
for ($i = 0; $i -lt $WaitIterations; $i++) {
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
    $parentExited = $true
    break
  }
  Start-Sleep -Milliseconds 500
}
if (-not $parentExited -and (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
  try {
    Write-Result 'aborted' "旧进程（PID $ParentPid）在等待超时后仍在运行，已中止本次替换，未改动程序文件"
  } catch {}
  exit 0
}
Start-Sleep -Milliseconds 400

# 2. 互斥锁防止并发覆盖
New-Item -ItemType Directory -Path $WorkRoot -Force | Out-Null
if (Test-Path $lockFile) {
  $age = (Get-Date) - (Get-Item $lockFile).LastWriteTime
  if ($age.TotalMinutes -lt 5) { exit 0 }
}
Set-Content -Path $lockFile -Value "$PID" -Encoding UTF8

$ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$extractDir = Join-Path $WorkRoot "extract-$ts"
$rollbackDir = Join-Path $WorkRoot "rollback-$ts"
$backedUp = @()
$applied = @()
$installCommitted = $false
$skippedAlreadyUpToDate = $false

try {
  # 同版本跳过（兼容 Syncthing 并发同步）
  $exePath = Join-Path $AppDir 'Asterloop.exe'
  if (Test-Path $exePath) {
    $curSha = (Get-FileHash -Algorithm SHA256 -Path $exePath).Hash.ToLowerInvariant()
    if ($curSha -eq $ExpectedExeSha.ToLowerInvariant()) {
      $skippedAlreadyUpToDate = $true
    }
  }

  if (-not $skippedAlreadyUpToDate) {
    New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
    New-Item -ItemType Directory -Path $rollbackDir -Force | Out-Null
    Expand-Archive -Path $ZipPath -DestinationPath $extractDir -Force

    $topItems = @(Get-ChildItem -Path $extractDir -Force)
    $payloadRoot = if ($topItems.Count -eq 1 -and $topItems[0].PSIsContainer) { $topItems[0].FullName } else { $extractDir }
    if (-not (Test-Path (Join-Path $payloadRoot 'Asterloop.exe'))) {
      throw '解压后的更新包缺少 Asterloop.exe'
    }

    # 备份旧运行文件至同步区外（严格保留 config/debug/logs/cache/history/.st*）
    foreach ($item in Get-ChildItem -Path $AppDir -Force) {
      if ($preserved -contains $item.Name.ToLowerInvariant()) { continue }
      Move-Item -Path $item.FullName -Destination (Join-Path $rollbackDir $item.Name) -Force
      $backedUp += $item.Name
    }

    # 移入新版运行文件（整套资源 + agent-patches）
    foreach ($item in Get-ChildItem -Path $payloadRoot -Force) {
      if ($preserved -contains $item.Name.ToLowerInvariant()) { continue }
      Move-Item -Path $item.FullName -Destination (Join-Path $AppDir $item.Name) -Force
      $applied += $item.Name
    }

    $newSha = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $AppDir 'Asterloop.exe')).Hash.ToLowerInvariant()
    if ($newSha -ne $ExpectedExeSha.ToLowerInvariant()) {
      throw '替换后 Asterloop.exe 哈希校验不匹配'
    }

    # ====== 安装成功提交边界：此后任何写记录/清理/重启异常绝不允许删除已验证的新版 ======
    $installCommitted = $true
  }
} catch {
  $errMsg = $_.Exception.Message
  if (-not $installCommitted) {
    foreach ($name in $applied) {
      if ($preserved -contains $name.ToLowerInvariant()) { continue }
      Remove-Item -Path (Join-Path $AppDir $name) -Recurse -Force -ErrorAction SilentlyContinue
    }
    $restoreMissing = @()
    foreach ($name in $backedUp) {
      $src = Join-Path $rollbackDir $name
      $dst = Join-Path $AppDir $name
      if (Test-Path $src) {
        try {
          Move-Item -Path $src -Destination $dst -Force
        } catch {
          $restoreMissing += $name
        }
      }
      if (-not (Test-Path $dst)) {
        $restoreMissing += $name
      }
    }
    Remove-Item -Path $extractDir -Recurse -Force -ErrorAction SilentlyContinue
    if ($restoreMissing.Count -eq 0) {
      Remove-Item -Path $rollbackDir -Recurse -Force -ErrorAction SilentlyContinue
      try { Write-Result 'rolled_back' "更新失败已自动回滚并核实旧版恢复：$errMsg" } catch {}
    } else {
      $missingText = ($restoreMissing | Select-Object -Unique) -join ', '
      try { Write-Result 'rollback_incomplete' "更新失败且部分文件未能自动恢复（$missingText），已保留备份目录 $rollbackDir：$errMsg" } catch {}
    }
  }
} finally {
  Remove-Item -Path $lockFile -Force -ErrorAction SilentlyContinue
}

# ====== 提交后的非破坏性收尾阶段：写记录/清理/重启失败仅提示，绝不删除新版程序 ======
if ($skippedAlreadyUpToDate) {
  try { Remove-Item -Path $StagedFile -Force -ErrorAction SilentlyContinue } catch {}
  try { Write-Result 'skipped' "已是 $TargetVersion，无需重复替换" } catch {}
  exit 0
}

if ($installCommitted) {
  try { Remove-Item -Path $StagedFile -Force -ErrorAction SilentlyContinue } catch {}
  try { Remove-Item -Path $extractDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  try { Remove-Item -Path $rollbackDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}

  try {
    Write-Result 'applied' "已成功更新至星回 $TargetVersion"
  } catch {}

  if ($Relaunch -eq 1) {
    $launchPath = if ($RelaunchExe) { $RelaunchExe } else { Join-Path $AppDir 'Asterloop.exe' }
    try {
      Start-Process -FilePath $launchPath -WorkingDirectory $AppDir
    } catch {
      $relaunchErr = $_.Exception.Message
      try {
        Write-Result 'applied_relaunch_failed' "已成功更新至星回 $TargetVersion，但自动重启失败（$relaunchErr），请手动启动 Asterloop.exe"
      } catch {}
    }
  }
}
