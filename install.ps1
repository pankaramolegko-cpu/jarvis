#requires -Version 5.1
<#
.SYNOPSIS
    Install Jarvis Second on Windows.

.DESCRIPTION
    Downloads the latest Windows build from GitHub Releases and runs it. If no
    release asset is available (or -Build is passed), builds the app from source
    with Node.js and installs an unpacked copy under %LOCALAPPDATA%.

.PARAMETER Portable
    Prefer the portable .exe from the release instead of the setup installer.

.PARAMETER Build
    Skip the download and build from source.

.PARAMETER Models
    Also download the optional sample 3D models (Iron Man suit and BMW M4)
    and extract them into %APPDATA%\Jarvis-Second\models.

.PARAMETER ModelsOnly
    Download and install only the sample 3D models, without touching the app.

.PARAMETER InstallDir
    Where a source build is installed. Defaults to %LOCALAPPDATA%\Programs\Jarvis Second.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1

.EXAMPLE
    .\install.ps1 -Build -InstallDir "D:\Apps\Jarvis Second"
#>
[CmdletBinding()]
param(
    [switch]$Portable,
    [switch]$Build,
    [switch]$Models,
    [switch]$ModelsOnly,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Jarvis Second'),
    [string]$Repo = 'pankaramolegko-cpu/jarvis'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Write-Step([string]$Text) {
    Write-Host ""
    Write-Host "==> $Text" -ForegroundColor Cyan
}

function Write-Note([string]$Text) {
    Write-Host "    $Text" -ForegroundColor DarkGray
}

function Get-ReleaseAsset {
    param([switch]$PreferPortable)

    Write-Step "Looking up the latest release"
    $headers = @{ 'User-Agent' = 'jarvis-install-script' }
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers

    $assets = @($release.assets)
    if ($assets.Count -eq 0) { return $null }

    $patterns = if ($PreferPortable) {
        @('*portable*.exe', '*Setup*.exe')
    } else {
        @('*Setup*.exe', '*setup*.exe', '*portable*.exe')
    }

    foreach ($pattern in $patterns) {
        $asset = $assets | Where-Object { $_.name -like $pattern } | Select-Object -First 1
        if ($asset) { return $asset }
    }
    return $null
}

function Install-FromRelease {
    $asset = Get-ReleaseAsset -PreferPortable:$Portable
    if (-not $asset) {
        Write-Note "No Windows asset found in the latest release."
        return $false
    }

    $target = Join-Path $env:TEMP $asset.name
    Write-Step "Downloading $($asset.name) ($([math]::Round($asset.size / 1MB, 1)) MB)"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $target -UseBasicParsing

    if (-not (Test-Path $target) -or (Get-Item $target).Length -lt 10MB) {
        Remove-Item $target -Force -ErrorAction SilentlyContinue
        throw "The download did not complete. Check your connection and try again."
    }

    if ($asset.name -like '*portable*') {
        Write-Step "Installing the portable build to $InstallDir"
        if (Test-Path $InstallDir) {
            Remove-Item $InstallDir -Recurse -Force
        }
        New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
        $exe = Join-Path $InstallDir 'Jarvis Second.exe'
        Copy-Item $target $exe -Force
        Remove-Item $target -Force -ErrorAction SilentlyContinue

        $desktop = [Environment]::GetFolderPath('Desktop')
        $startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
        New-Shortcut -Path (Join-Path $desktop 'Jarvis Second.lnk') -Target $exe -WorkDir $InstallDir -Icon $exe
        New-Shortcut -Path (Join-Path $startMenu 'Jarvis Second.lnk') -Target $exe -WorkDir $InstallDir -Icon $exe

        Write-Host ""
        Write-Host "Jarvis Second is installed to:" -ForegroundColor Green
        Write-Host "  $InstallDir" -ForegroundColor Green
        return $true
    }

    Write-Step "Running $($asset.name)"
    Write-Note "This build is unsigned, so Windows SmartScreen may ask you to confirm."
    $proc = Start-Process -FilePath $target -Wait -PassThru

    if ($proc.ExitCode -ne 0) {
        throw "The installer exited with code $($proc.ExitCode)."
    }

    Write-Host ""
    Write-Host "Jarvis Second is installed." -ForegroundColor Green
    return $true
}

function Get-NpmCommand {
    $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $cmd = Get-Command npm -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function New-Shortcut {
    param([string]$Path, [string]$Target, [string]$WorkDir, [string]$Icon)

    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($Path)
    $shortcut.TargetPath = $Target
    $shortcut.WorkingDirectory = $WorkDir
    $shortcut.IconLocation = $Icon
    $shortcut.Description = 'Jarvis Second'
    $shortcut.Save()
}

function Install-FromSource {
    Write-Step "Building Jarvis Second from source"

    if (-not (Test-Path (Join-Path $ScriptDir 'package.json'))) {
        throw "package.json was not found next to install.ps1. Clone the repository first, or download a prebuilt release."
    }

    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        throw "Node.js 20+ is required to build from source. Install it from https://nodejs.org and run this script again."
    }

    $nodeVersion = [int]((& $node.Source --version).TrimStart('v').Split('.')[0])
    if ($nodeVersion -lt 20) {
        throw "Node.js 20 or newer is required (found $(& $node.Source --version))."
    }

    $npm = Get-NpmCommand
    if (-not $npm) {
        throw "npm was not found. Reinstall Node.js with npm included."
    }

    Push-Location $ScriptDir
    try {
        Write-Step "Installing dependencies"
        & $npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE." }

        Write-Step "Bundling the app"
        & $npm run pack
        if ($LASTEXITCODE -ne 0) { throw "The build failed with exit code $LASTEXITCODE." }
    } finally {
        Pop-Location
    }

    $unpacked = Join-Path $ScriptDir 'release\win-unpacked'
    $exe = Join-Path $unpacked 'Jarvis Second.exe'
    if (-not (Test-Path $exe)) {
        throw "The build finished but $exe was not found."
    }

    Write-Step "Installing to $InstallDir"
    if (Test-Path $InstallDir) {
        Remove-Item $InstallDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Copy-Item -Path (Join-Path $unpacked '*') -Destination $InstallDir -Recurse -Force

    $installedExe = Join-Path $InstallDir 'Jarvis Second.exe'
    $desktop = [Environment]::GetFolderPath('Desktop')
    $startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    New-Shortcut -Path (Join-Path $desktop 'Jarvis Second.lnk') -Target $installedExe -WorkDir $InstallDir -Icon $installedExe
    New-Shortcut -Path (Join-Path $startMenu 'Jarvis Second.lnk') -Target $installedExe -WorkDir $InstallDir -Icon $installedExe

    Write-Host ""
    Write-Host "Jarvis Second is installed to:" -ForegroundColor Green
    Write-Host "  $InstallDir" -ForegroundColor Green
    return $true
}

function Install-Models {
    Write-Step "Downloading the optional 3D models pack"

    $headers = @{ 'User-Agent' = 'jarvis-install-script' }
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/tags/models-v1.0.0" -Headers $headers
    $asset = $release.assets | Where-Object { $_.name -like '*.zip' } | Select-Object -First 1
    if (-not $asset) {
        throw "The models pack was not found in the models-v1.0.0 release."
    }

    $zip = Join-Path $env:TEMP $asset.name
    Write-Note "$($asset.name) ($([math]::Round($asset.size / 1MB, 1)) MB)"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
    if (-not (Test-Path $zip) -or (Get-Item $zip).Length -lt 100MB) {
        Remove-Item $zip -Force -ErrorAction SilentlyContinue
        throw "The models pack download did not complete."
    }

    $modelsDir = Join-Path $env:APPDATA 'Jarvis-Second\models'
    New-Item -ItemType Directory -Force -Path $modelsDir | Out-Null

    Write-Step "Extracting models to $modelsDir"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $tmp = Join-Path $env:TEMP ('jarvis-models-' + [guid]::NewGuid().ToString('N'))
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
    foreach ($folder in @('iron-man', 'BMW-M4')) {
        $from = Join-Path $tmp $folder
        if (-not (Test-Path $from)) { continue }
        $to = Join-Path $modelsDir $folder
        if (Test-Path $to) { Remove-Item $to -Recurse -Force }
        Move-Item -Path $from -Destination $to
    }
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $zip -Force -ErrorAction SilentlyContinue

    Write-Host "Models installed. Try: 'show me the Iron Man suit'." -ForegroundColor Green
}

try {
    if ($ModelsOnly) {
        Install-Models
    } else {
        if (-not $Build) {
            $done = Install-FromRelease
            if (-not $done) {
                Write-Note "Falling back to a source build."
                $Build = $true
            }
        }
        if ($Build) {
            Install-FromSource | Out-Null
        }
        if ($Models) {
            Install-Models
        }
    }
} catch {
    Write-Host ""
    Write-Host "Installation failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "You can also download a build manually from https://github.com/$Repo/releases" -ForegroundColor Yellow
    exit 1
}

Write-Host ""
if ($ModelsOnly) {
    Write-Host "Done. The sample models are ready." -ForegroundColor Green
} else {
    Write-Host "Done. Launch Jarvis Second from the desktop shortcut or the Start menu." -ForegroundColor Green
}
