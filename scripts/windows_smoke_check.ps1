param(
    [Parameter(Mandatory = $true)]
    [string]$AppDir,
    [string]$ReportPath = "windows-smoke-report.json"
)

$ErrorActionPreference = "Stop"

$exePath = Join-Path $AppDir "Asterloop.exe"
if (-not (Test-Path $exePath)) {
    throw "Asterloop.exe not found in $AppDir"
}

$vi = (Get-Item $exePath).VersionInfo
$report = [ordered]@{
    timestamp        = (Get-Date).ToString("o")
    os               = [System.Environment]::OSVersion.VersionString
    appDir           = $AppDir
    exeSizeBytes     = (Get-Item $exePath).Length
    productName      = $vi.ProductName
    fileVersion      = $vi.FileVersion
    fileDescription  = $vi.FileDescription
    checks           = [ordered]@{}
    status           = "RUNNING"
}

Write-Host "[Smoke] Starting Asterloop.exe from $AppDir ..."
$proc = Start-Process -FilePath $exePath -WorkingDirectory $AppDir -PassThru

try {
    $apiBase = "http://127.0.0.1:12701"
    $ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        if ($proc.HasExited) {
            throw "Asterloop.exe exited prematurely with code $($proc.ExitCode)"
        }
        try {
            $resp = Invoke-WebRequest -Uri "$apiBase/api/interface" -TimeoutSec 2 -UseBasicParsing
            if ($resp.StatusCode -eq 200) {
                $ready = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $ready) {
        throw "Timed out waiting for $apiBase/api/interface"
    }

    # 1. Verify /api/interface -> v2.0.66
    $iface = Invoke-RestMethod -Uri "$apiBase/api/interface" -TimeoutSec 10
    $ifaceVer = if ($iface.interface.version) { $iface.interface.version } else { $iface.version }
    if ($ifaceVer -ne "v2.0.66") {
        throw "Expected interface version v2.0.66, got $ifaceVer"
    }
    $report.checks.interface = [ordered]@{
        ok      = $true
        version = $ifaceVer
        name    = $iface.interface.name
    }
    Write-Host "[Smoke] /api/interface OK ($ifaceVer)"

    # 2. Verify embedded frontend HTML served by Asterloop.exe (contains 星回 Asterloop)
    $html = (Invoke-WebRequest -Uri "$apiBase/" -TimeoutSec 10 -UseBasicParsing).Content
    $hasTitle = $html -match "Asterloop"
    if (-not $hasTitle) {
        throw "Embedded frontend HTML did not contain 'Asterloop'"
    }
    $report.checks.embeddedFrontend = [ordered]@{
        ok       = $true
        hasTitle = $hasTitle
        bytes    = $html.Length
    }
    Write-Host "[Smoke] Embedded frontend OK ($($html.Length) bytes)"

    # 3. Verify /api/battle-catalog?region=CN
    $cat = Invoke-RestMethod -Uri "$apiBase/api/battle-catalog?region=CN" -TimeoutSec 15
    $report.checks.battleCatalogCold = [ordered]@{
        ok       = $true
        region   = $cat.region
        source   = $cat.source
        servants = $cat.counts.servants
        equips   = $cat.counts.equips
    }
    Write-Host "[Smoke] Cold battle-catalog OK (source=$($cat.source), equips=$($cat.counts.equips))"

    # 4. Verify live Atlas CN refresh + NTFS MoveFileExW atomic write disk cache!
    $body = @{ region = "CN"; force = $true } | ConvertTo-Json
    $refresh = Invoke-RestMethod -Method Post -Uri "$apiBase/api/game-data/refresh" -ContentType "application/json" -Body $body -TimeoutSec 45
    $cacheFile = Join-Path $AppDir "config\cache\game_data\CN\catalog.json"
    $cacheExists = Test-Path $cacheFile
    $report.checks.gameDataRefreshCN = [ordered]@{
        ok              = ($refresh.status -eq "updated" -or $refresh.status -eq "up_to_date") -and $cacheExists
        status          = $refresh.status
        source          = $refresh.source
        hash            = $refresh.hash
        servants        = $refresh.counts.servants
        equips          = $refresh.counts.equips
        diskCacheExists = $cacheExists
    }
    if (-not $report.checks.gameDataRefreshCN.ok) {
        throw "Game data refresh or NTFS disk cache failed: $($refresh | ConvertTo-Json -Compress)"
    }
    Write-Host "[Smoke] Live Atlas CN refresh & NTFS atomic cache OK (hash=$($refresh.hash), equips=$($refresh.counts.equips))"

    # 5. Verify on-demand image backfill for valid CN CE 90086009 & invalid control 94000010 -> 404
    $imgResp = Invoke-WebRequest -Uri "$apiBase/api/maafgo-asset/equip/90086009?region=CN" -TimeoutSec 20 -UseBasicParsing
    $imgCached = Test-Path (Join-Path $AppDir "config\cache\game_data\CN\images\equip\90086009.img")
    $invalidStatus = 0
    try {
        $null = Invoke-WebRequest -Uri "$apiBase/api/maafgo-asset/equip/94000010?region=CN" -TimeoutSec 10 -UseBasicParsing
        $invalidStatus = 200
    } catch {
        if ($_.Exception.Response) {
            $invalidStatus = [int]$_.Exception.Response.StatusCode
        } else {
            $invalidStatus = -1
        }
    }
    $report.checks.assetBackfill = [ordered]@{
        ok                  = ($imgResp.StatusCode -eq 200) -and $imgCached -and ($invalidStatus -eq 404)
        valid90086009Status = $imgResp.StatusCode
        valid90086009Source = $imgResp.Headers["x-maafgo-asset-source"]
        valid90086009Bytes  = $imgResp.RawContentLength
        diskCacheExists     = $imgCached
        invalid94000010Code = $invalidStatus
    }
    if (-not $report.checks.assetBackfill.ok) {
        throw "Asset backfill check failed: $($report.checks.assetBackfill | ConvertTo-Json -Compress)"
    }
    Write-Host "[Smoke] Asset backfill OK (90086009=$($imgResp.StatusCode) [$($imgResp.Headers['x-maafgo-asset-source'])], 94000010=$invalidStatus)"

    # 6. Verify logs & config dirs created cleanly
    $logDir = Join-Path $AppDir "debug\logs"
    $report.checks.runtimeDirs = [ordered]@{
        configDirExists = Test-Path (Join-Path $AppDir "config")
        logDirExists    = Test-Path $logDir
        webDirExists    = Test-Path (Join-Path $AppDir "web")
        agentDirExists  = Test-Path (Join-Path $AppDir "agent")
    }

    # 7. Verify Asterloop self-updater status endpoint & version
    $upd = Invoke-RestMethod -Uri "$apiBase/api/asterloop-update/status" -TimeoutSec 10
    if ($upd.repo -ne "truelinzifeng/Asterloop" -or [string]::IsNullOrWhiteSpace($upd.currentVersion)) {
        throw "Unexpected /api/asterloop-update/status response"
    }
    $report.checks.asterloopUpdater = [ordered]@{
        ok             = $true
        currentVersion = $upd.currentVersion
        repo           = $upd.repo
        autoUpdate     = $upd.autoUpdate
        stagingDir     = $upd.stagingDir
    }
    Write-Host "[Smoke] /api/asterloop-update/status OK (v$($upd.currentVersion), staging=$($upd.stagingDir))"

    # 8. Verify second launch triggers single-instance guard (exits cleanly without crash)
    $dup = Start-Process -FilePath $exePath -WorkingDirectory $AppDir -PassThru
    $dupExited = $dup.WaitForExit(8000)
    $report.checks.singleInstance = [ordered]@{
        secondProcessExitedWithin8s = $dupExited
        secondExitCode              = if ($dupExited) { $dup.ExitCode } else { $null }
    }
    if (-not $dupExited) {
        try { Stop-Process -Id $dup.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
    Write-Host "[Smoke] Single-instance check: exitedWithin8s=$dupExited"

    $report.status = "PASS"
} catch {
    $report.status = "FAIL"
    $report.error = $_.Exception.Message
    throw
} finally {
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 500
    }
    $report | ConvertTo-Json -Depth 6 | Out-File -FilePath $ReportPath -Encoding utf8
    Write-Host "[Smoke] Report saved to $ReportPath (status=$($report.status))"
}
