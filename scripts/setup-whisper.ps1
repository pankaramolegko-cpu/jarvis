param(
  [string]$Dest = ""
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {}

if (-not $Dest) {
  $Dest = Join-Path $env:APPDATA 'Jarvis\whisper'
}

Write-Output "Install target: $Dest"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$modelDir = Join-Path $Dest 'models'
New-Item -ItemType Directory -Force -Path $modelDir | Out-Null

function Find-WhisperExe([string]$Root) {
  foreach ($name in @('whisper-cli.exe', 'whisper.exe', 'main.exe')) {
    $hit = Get-ChildItem -Path $Root -Recurse -Filter $name -File -ErrorAction SilentlyContinue |
      Where-Object { $_.Length -gt 96KB } |
      Select-Object -First 1
    if ($hit) { return $hit }
  }
  return $null
}

$existingExe = Find-WhisperExe $Dest
$modelPath = Join-Path $modelDir 'ggml-base.en.bin'

if ($existingExe -and (Test-Path $modelPath)) {
  Write-Output "Speech engine already installed: $($existingExe.FullName)"
  exit 0
}

if (-not $existingExe) {
  Write-Output 'Looking up the latest whisper.cpp Windows build…'
  $headers = @{ 'User-Agent' = 'jarvis-setup' }
  $releases = Invoke-RestMethod -Uri 'https://api.github.com/repos/ggerganov/whisper.cpp/releases?per_page=20' -Headers $headers
  $asset = $null
  foreach ($rel in $releases) {
    $candidate = $rel.assets | Where-Object { $_.name -eq 'whisper-bin-x64.zip' } | Select-Object -First 1
    if ($candidate) { $asset = $candidate; break }
  }
  if (-not $asset) {
    throw 'Could not locate a Windows whisper.cpp build on GitHub. Check your internet connection.'
  }

  $zip = Join-Path $env:TEMP ('jarvis-whisper-' + [guid]::NewGuid().ToString('N') + '.zip')
  $tmp = Join-Path $env:TEMP ('jarvis-whisper-' + [guid]::NewGuid().ToString('N'))
  Write-Output ("Downloading whisper.cpp ({0} MB)…" -f [math]::Round($asset.size / 1MB, 1))
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
  Write-Output 'Extracting…'
  Expand-Archive -Path $zip -DestinationPath $tmp -Force

  $exe = Find-WhisperExe $tmp
  if (-not $exe) {
    throw 'The downloaded archive did not contain a whisper.cpp executable.'
  }

  Write-Output "Installing engine files to $Dest"
  Copy-Item -Path (Join-Path $exe.DirectoryName '*') -Destination $Dest -Recurse -Force
  $parent = $exe.Directory.Parent
  if ($parent) {
    Get-ChildItem -Path $parent.FullName -File -Include '*.dll' -ErrorAction SilentlyContinue | Copy-Item -Destination $Dest -Force
  }

  # Drop the tiny `main.exe` deprecation shim if the archive shipped one; it only
  # prints a warning and would be picked up by mistake by older launchers.
  $shim = Join-Path $Dest 'main.exe'
  if ((Test-Path $shim) -and ((Get-Item $shim).Length -lt 96KB)) {
    Remove-Item $shim -Force -ErrorAction SilentlyContinue
  }

  Remove-Item -Path $zip -Force -ErrorAction SilentlyContinue
  Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not (Test-Path $modelPath)) {
  $tmpModel = Join-Path $env:TEMP ('jarvis-model-' + [guid]::NewGuid().ToString('N') + '.bin')
  Write-Output 'Downloading English speech model (~142 MB)…'
  Invoke-WebRequest -Uri 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin' -OutFile $tmpModel -UseBasicParsing
  $size = (Get-Item $tmpModel).Length
  if ($size -lt 50MB) {
    Remove-Item $tmpModel -Force -ErrorAction SilentlyContinue
    throw 'The speech model download was incomplete. Try again.'
  }
  Move-Item -Path $tmpModel -Destination $modelPath -Force
  Write-Output 'Model downloaded.'
}

$finalExe = Find-WhisperExe $Dest
if (-not $finalExe) { throw 'Installation failed: executable missing.' }
Write-Output "Done. Engine: $($finalExe.Name)  Model: ggml-base.en.bin"
exit 0
