param(
    [switch]$NonInteractive
)

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }

function Get-TokenFilePath {
    $homeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
    return (Join-Path $homeDir '.github_read_token')
}

function Normalize-TokenValue {
    param([string]$Raw)
    if (-not $Raw) { return $null }
    foreach ($line in ($Raw -split "`r?`n")) {
        $t = $line.Trim().Trim([char]0xFEFF)
        if ($t -and -not $t.StartsWith('#')) { return $t }
    }
    return $null
}

function Get-GitHubReadToken {
    $t = Normalize-TokenValue $env:GH_READ_TOKEN
    if ($t) { return $t }
    $t = Normalize-TokenValue $env:GITHUB_TOKEN
    if ($t) { return $t }
    foreach ($p in @((Get-TokenFilePath), (Join-Path $scriptDir '.gh_token'))) {
        if ($p -and (Test-Path -LiteralPath $p)) {
            $raw = Get-Content -LiteralPath $p -Raw -ErrorAction SilentlyContinue
            $t = Normalize-TokenValue $raw
            if ($t) { return $t }
        }
    }
    return $null
}

function Save-GitHubReadToken {
    param([string]$Token)
    $path = Get-TokenFilePath
    [System.IO.File]::WriteAllText($path, ($Token.Trim() + "`n"), (New-Object System.Text.UTF8Encoding $false))
    return $path
}

function Test-IsInteractiveConsole {
    if ($NonInteractive) { return $false }
    try {
        return ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected)
    } catch {
        return [Environment]::UserInteractive
    }
}

function Get-HttpStatusCodeFromError {
    param($ErrorRecord)
    try {
        $resp = $ErrorRecord.Exception.Response
        if ($resp -and $resp.StatusCode) { return [int]$resp.StatusCode }
    } catch {}
    return 0
}

function Invoke-DownloadPostSPSignZip {
    param([string]$OutFile, [string]$Token)
    $branches = @('main', 'master')
    $lastErr = $null
    $sawAuthErr = $false
    foreach ($br in $branches) {
        try {
            if ($Token) {
                $uri = "https://api.github.com/repos/thincole/PostSPSign/zipball/$br"
                $headers = @{
                    Authorization          = "Bearer $Token"
                    Accept                 = 'application/vnd.github+json'
                    'X-GitHub-Api-Version' = '2022-11-28'
                    'User-Agent'           = 'PostSPSign-Updater/1.0'
                }
                Invoke-WebRequest -Uri $uri -Headers $headers -OutFile $OutFile -UseBasicParsing
            } else {
                $uri = "https://github.com/thincole/PostSPSign/archive/refs/heads/$br.zip"
                Invoke-WebRequest -Uri $uri -Headers @{ 'User-Agent' = 'PostSPSign-Updater/1.0' } -OutFile $OutFile -UseBasicParsing
            }
            return @{ Ok = $true; AuthError = $false; Error = $null }
        } catch {
            $lastErr = $_
            $code = Get-HttpStatusCodeFromError $_
            if ($code -in 401, 403, 404) { $sawAuthErr = $true }
            if ($code -in 401, 403) { break }
        }
    }
    return @{ Ok = $false; AuthError = $sawAuthErr; Error = $lastErr }
}

Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host "     TU DONG CAP NHAT PHAN MEM TU GITHUB" -ForegroundColor Cyan
Write-Host "     Repository: https://github.com/thincole/PostSPSign" -ForegroundColor Cyan
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host ""

$tempDir = Join-Path $scriptDir 'temp_update_bat'
if (Test-Path $tempDir) {
    Remove-Item -Recurse -Force $tempDir
}
New-Item -ItemType Directory -Path $tempDir | Out-Null

$zipPath = Join-Path $tempDir 'update.zip'
$extractDir = Join-Path $tempDir 'extracted'

try {
    Write-Host "[1/4] Dang ket noi va tai ban cap nhat tu GitHub..." -ForegroundColor Yellow
    $ghToken = Get-GitHubReadToken
    if ($ghToken) {
        Write-Host "      -> Phat hien GitHub Read-only token, tai qua GitHub Zipball API..." -ForegroundColor Gray
    }

    $dl = Invoke-DownloadPostSPSignZip -OutFile $zipPath -Token $ghToken
    if (-not $dl.Ok -and $dl.AuthError) {
        $tokFile = Get-TokenFilePath
        if ($ghToken) {
            Write-Host "[!] Repo la Private hoac GitHub Read-only token da het han / khong du quyen." -ForegroundColor Yellow
        } else {
            Write-Host "[!] Repo dang o che do Private - can GitHub Read-only PAT (Contents: Read-only)." -ForegroundColor Yellow
        }
        if (Test-IsInteractiveConsole) {
            $entered = Normalize-TokenValue (Read-Host "Dan GitHub Read-only PAT (chi nhap 1 lan cho may nay, Enter de huy)")
            if ($entered) {
                $savedPath = Save-GitHubReadToken $entered
                Write-Host "[OK] Da luu token cuc bo tai: $savedPath" -ForegroundColor Green
                $dl = Invoke-DownloadPostSPSignZip -OutFile $zipPath -Token $entered
            }
        } else {
            Write-Host "    -> Luu GitHub Read-only PAT vao: $tokFile (hoac bien GH_READ_TOKEN)." -ForegroundColor Yellow
        }
    }

    if (-not $dl.Ok) {
        throw $dl.Error.Exception
    }

    Write-Host "[2/4] Dang giai nen du lieu..." -ForegroundColor Yellow
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force

    $root = Get-ChildItem -Path $extractDir | Where-Object { $_.PSIsContainer } | Select-Object -First 1
    $sourcePath = if ($root) { $root.FullName } else { $extractDir }

    Write-Host "[3/4] Dang ghi de ma nguon (Giu nguyen CSDL, Luong & .env)..." -ForegroundColor Yellow
    $exclude = @(
        'node.exe',
        'bin',
        'day-code-github.bat',
        '.env',
        '.gh_token',
        '.machine_id',
        'database.sqlite',
        'database.sqlite-shm',
        'database.sqlite-wal',
        'uploads',
        'node_modules',
        '.git',
        'temp_update_bat'
    )

    $adbCfgPath = Join-Path $scriptDir 'src\database\adb_selected_devices.json'
    $adbCfgBackup = $null
    if (Test-Path $adbCfgPath) {
        $adbCfgBackup = Get-Content -Path $adbCfgPath -Raw
    }

    Get-ChildItem -Path $sourcePath -Force | ForEach-Object {
        if ($exclude -contains $_.Name -or $_.Name -like '*.rar' -or $_.Name -like '*.zip') {
            return
        }
        Copy-Item -Path $_.FullName -Destination $scriptDir -Recurse -Force
    }

    if ($null -ne $adbCfgBackup) {
        [System.IO.File]::WriteAllText($adbCfgPath, $adbCfgBackup, (New-Object System.Text.UTF8Encoding $false))
    }

    Write-Host "[4/4] Dang don dep bo nho tam..." -ForegroundColor Yellow
    Remove-Item -Recurse -Force $tempDir

    $newVer = '26.0.1'
    $verFile = Join-Path $scriptDir 'VERSION'
    if (Test-Path $verFile) {
        $newVer = (Get-Content -Path $verFile -Raw).Trim()
    }

    Write-Host ""
    Write-Host "=======================================================" -ForegroundColor Green
    Write-Host "   CAP NHAT HOAN TAT THANH CONG - PHIEN BAN $newVer" -ForegroundColor Green
    Write-Host "   Vui long khoi dong lai phan mem qua file start.bat" -ForegroundColor Green
    Write-Host "=======================================================" -ForegroundColor Green
    Write-Host ""
    exit 0
} catch {
    Write-Host "[LOI] Tai/cap nhat tu GitHub that bai: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "      Neu repo la Private, luu GitHub Read-only PAT vao: $(Get-TokenFilePath)" -ForegroundColor DarkYellow
    Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
    exit 1
}
