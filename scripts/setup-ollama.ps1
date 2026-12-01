param(
  [string]$Model = "qwen2.5:3b"
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {}

function Find-Ollama {
  $paths = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'),
    (Join-Path $env:ProgramFiles 'Ollama\ollama.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Ollama\ollama.exe')
  )
  foreach ($p in $paths) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  $cmd = Get-Command ollama -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

$exe = Find-Ollama
if (-not $exe) {
  Write-Output 'Downloading Ollama installer…'
  $installer = Join-Path $env:TEMP 'OllamaSetup.exe'
  Invoke-WebRequest -Uri 'https://ollama.com/download/OllamaSetup.exe' -OutFile $installer -UseBasicParsing
  Write-Output ("Installer downloaded ({0} MB). Running silent install…" -f [math]::Round((Get-Item $installer).Length / 1MB, 1))
  Start-Process -FilePath $installer -ArgumentList '/S' -Wait
  Start-Sleep -Seconds 3
  $exe = Find-Ollama
}

if (-not $exe) {
  throw 'Ollama installation did not complete. Install it manually from ollama.com and try again.'
}

Write-Output "Ollama: $exe"

$running = $false
try {
  Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 | Out-Null
  $running = $true
} catch {
  $running = $false
}

if (-not $running) {
  Write-Output 'Starting Ollama service…'
  Start-Process -FilePath $exe -ArgumentList 'serve' -WindowStyle Hidden
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 700
    try {
      Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 | Out-Null
      $running = $true
      break
    } catch {}
  }
}

if (-not $running) {
  throw 'Ollama is installed but the service did not start. Open Ollama once, then retry.'
}

Write-Output "Pulling model $Model (this can take a few minutes)…"
& $exe pull $Model
if ($LASTEXITCODE -ne 0) {
  throw "Model download failed (exit $LASTEXITCODE)."
}

Write-Output "Done. Local model $Model is ready."
exit 0
