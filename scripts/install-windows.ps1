param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
$ToolsRoot = Join-Path $env:LOCALAPPDATA 'YukiBot\tools'
$NodeHome = Join-Path $ToolsRoot 'node'
$FfmpegHome = Join-Path $ToolsRoot 'ffmpeg'
$FfmpegBin = Join-Path $FfmpegHome 'bin'
$WorkRoot = Join-Path $env:TEMP ('YukiBotInstaller-' + [guid]::NewGuid().ToString('N'))

function Write-Step([string]$Message) {
  Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Get-VersionNumber([string]$Text) {
  if ($Text -match 'v?(\d+\.\d+\.\d+)') {
    return [version]$Matches[1]
  }
  return $null
}

function Get-CommandVersion([string]$Executable, [string[]]$Arguments) {
  try {
    $lines = & $Executable @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { return $null }
    $firstLine = ($lines | Select-Object -First 1 | Out-String).Trim()
    return Get-VersionNumber $firstLine
  } catch {
    return $null
  }
}

function Get-VerifiedDownload([string]$Uri, [string]$Destination, [string]$ExpectedSha256) {
  Write-Host "Descargando $([IO.Path]::GetFileName($Destination)) ..."
  Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $Destination
  $actual = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $ExpectedSha256.ToLowerInvariant()) {
    throw "La verificacion SHA-256 fallo para $Destination."
  }
}

function Test-FfmpegBin([string]$BinPath) {
  $ffmpeg = Join-Path $BinPath 'ffmpeg.exe'
  $ffprobe = Join-Path $BinPath 'ffprobe.exe'
  if (!(Test-Path -LiteralPath $ffmpeg) -or !(Test-Path -LiteralPath $ffprobe)) { return $false }

  try {
    $ffmpegVersion = & $ffmpeg -version 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { return $false }
    $ffprobeVersion = & $ffprobe -version 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { return $false }
    $encoders = & $ffmpeg -hide_banner -encoders 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { return $false }
    return ($encoders.Contains('libwebp_anim') -and $encoders.Contains('libopus'))
  } catch {
    return $false
  }
}

function Install-NodeRuntime {
  Write-Step 'Comprobando Node.js y npm'
  New-Item -ItemType Directory -Path $ToolsRoot -Force | Out-Null

  if (Test-Path -LiteralPath (Join-Path $NodeHome 'node.exe')) {
    $localNode = Join-Path $NodeHome 'node.exe'
    $localNpm = Join-Path $NodeHome 'npm.cmd'
    $localNodeVersion = Get-CommandVersion $localNode @('--version')
    $localNpmVersion = Get-CommandVersion $localNpm @('--version')
    if ($localNodeVersion -ge [version]'22.13.0' -and $localNpmVersion -ge [version]'10.9.4') {
      $script:NodeExe = $localNode
      $script:NpmCmd = $localNpm
      Write-Host "Runtime local ya valido: Node $localNodeVersion, npm $localNpmVersion"
      return
    }
    $backup = Join-Path $ToolsRoot ('node-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Move-Item -LiteralPath $NodeHome -Destination $backup
  }

  $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  $systemNpm = Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($systemNode -and $systemNpm) {
    $systemNodeVersion = Get-CommandVersion $systemNode.Source @('--version')
    $systemNpmVersion = Get-CommandVersion $systemNpm.Source @('--version')
    if ($systemNodeVersion -ge [version]'22.13.0' -and $systemNpmVersion -ge [version]'10.9.4') {
      $script:NodeExe = $systemNode.Source
      $script:NpmCmd = $systemNpm.Source
      Write-Host "Runtime del sistema valido: Node $systemNodeVersion, npm $systemNpmVersion"
      return
    }
  }

  $releaseList = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json'
  $release = $releaseList | Where-Object {
    $_.version -match '^v22\.' -and $_.lts -and $_.files -contains 'win-x64-zip'
  } | Select-Object -First 1
  if (!$release -or (Get-VersionNumber $release.version) -lt [version]'22.13.0' -or (Get-VersionNumber $release.npm) -lt [version]'10.9.4') {
    throw 'No se encontro un Node.js 22 LTS que cumpla los requisitos del proyecto.'
  }

  $version = $release.version
  $archiveName = "node-$version-win-x64.zip"
  $archive = Join-Path $WorkRoot $archiveName
  $checksumFile = Join-Path $WorkRoot 'node-SHASUMS256.txt'
  Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$version/SHASUMS256.txt" -OutFile $checksumFile
  $checksumLine = Get-Content -LiteralPath $checksumFile | Where-Object { $_ -match ("\s+\*?" + [regex]::Escape($archiveName) + '$') } | Select-Object -First 1
  if (!$checksumLine -or $checksumLine -notmatch '^([a-fA-F0-9]{64})\s+') {
    throw "No se pudo verificar el checksum de $archiveName."
  }
  $expectedSha256 = ($checksumLine -split '\s+')[0]
  Get-VerifiedDownload "https://nodejs.org/dist/$version/$archiveName" $archive $expectedSha256

  $extract = Join-Path $WorkRoot 'node-extract'
  Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force
  $nodeFile = Get-ChildItem -LiteralPath $extract -Filter 'node.exe' -Recurse | Select-Object -First 1
  if (!$nodeFile) { throw 'El archivo de Node.js no contiene node.exe.' }

  $stage = Join-Path $ToolsRoot ('node-stage-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $stage -Force | Out-Null
  Get-ChildItem -LiteralPath $nodeFile.Directory.FullName | Copy-Item -Destination $stage -Recurse -Force
  if (Test-Path -LiteralPath $NodeHome) {
    $backup = Join-Path $ToolsRoot ('node-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Move-Item -LiteralPath $NodeHome -Destination $backup
  }
  Move-Item -LiteralPath $stage -Destination $NodeHome

  $script:NodeExe = Join-Path $NodeHome 'node.exe'
  $script:NpmCmd = Join-Path $NodeHome 'npm.cmd'
  $env:PATH = "$NodeHome;$env:PATH"
  $installedNodeVersion = Get-CommandVersion $script:NodeExe @('--version')
  $installedNpmVersion = Get-CommandVersion $script:NpmCmd @('--version')
  if ($installedNodeVersion -lt [version]'22.13.0' -or $installedNpmVersion -lt [version]'10.9.4') {
    throw "El runtime descargado no cumple los requisitos (Node $installedNodeVersion, npm $installedNpmVersion)."
  }
  Write-Host "Instalado Node $installedNodeVersion y npm $installedNpmVersion en el perfil del usuario."
}

function Install-FfmpegRuntime {
  Write-Step 'Comprobando FFmpeg, FFprobe y los codificadores requeridos'
  if (Test-FfmpegBin $FfmpegBin) {
    Write-Host 'FFmpeg y FFprobe ya funcionan y tienen libwebp_anim y libopus.'
  } else {
    $archiveUri = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
    $checksumUri = "$archiveUri.sha256"
    $checksumFile = Join-Path $WorkRoot 'ffmpeg.sha256'
    Invoke-WebRequest -UseBasicParsing -Uri $checksumUri -OutFile $checksumFile
    $checksumText = (Get-Content -LiteralPath $checksumFile -Raw).Trim()
    if ($checksumText -notmatch '^([a-fA-F0-9]{64})') { throw 'El sitio de FFmpeg devolvio un checksum SHA-256 no valido.' }
    $expectedSha256 = $checksumText.Substring(0, 64)

    $archive = Join-Path $WorkRoot 'ffmpeg-release-essentials.zip'
    Get-VerifiedDownload $archiveUri $archive $expectedSha256
    $extract = Join-Path $WorkRoot 'ffmpeg-extract'
    Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force
    $ffmpegFile = Get-ChildItem -LiteralPath $extract -Filter 'ffmpeg.exe' -Recurse | Select-Object -First 1
    if (!$ffmpegFile) { throw 'El paquete descargado de FFmpeg no contiene ffmpeg.exe.' }
    $sourceBin = $ffmpegFile.Directory.FullName
    if (!(Test-Path -LiteralPath (Join-Path $sourceBin 'ffprobe.exe'))) { throw 'El paquete descargado no contiene ffprobe.exe.' }

    if (!(Test-FfmpegBin $sourceBin)) {
      throw 'El paquete descargado no pudo iniciar FFmpeg/FFprobe o carece de libwebp_anim/libopus.'
    }

    $stage = Join-Path $ToolsRoot ('ffmpeg-stage-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    Get-ChildItem -LiteralPath $sourceBin | Copy-Item -Destination $stage -Recurse -Force
    if (Test-Path -LiteralPath $FfmpegHome) {
      $backup = Join-Path $ToolsRoot ('ffmpeg-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
      Move-Item -LiteralPath $FfmpegHome -Destination $backup
    }
    New-Item -ItemType Directory -Path $FfmpegHome -Force | Out-Null
    Move-Item -LiteralPath $stage -Destination $FfmpegBin
    if (!(Test-FfmpegBin $FfmpegBin)) { throw 'La instalacion local de FFmpeg no paso la verificacion final.' }
    Write-Host 'FFmpeg y FFprobe se instalaron y probaron correctamente.'
  }

  $legacy = @(
    foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
      $candidate = Join-Path $ProjectRoot $name
      if (Test-Path -LiteralPath $candidate) { $candidate }
    }
  )
  if ($legacy.Count -gt 0) {
    $backup = Join-Path $ToolsRoot ('legacy-executables-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $backup -Force | Out-Null
    foreach ($file in $legacy) { Move-Item -LiteralPath $file -Destination $backup }
    Write-Host "Se guardaron los ejecutables incompletos encontrados en la raiz en: $backup"
  }
}

try {
  if (![Environment]::Is64BitOperatingSystem) { throw 'Este instalador requiere Windows de 64 bits.' }
  New-Item -ItemType Directory -Path $ToolsRoot -Force | Out-Null
  New-Item -ItemType Directory -Path $WorkRoot -Force | Out-Null

  Install-NodeRuntime
  Install-FfmpegRuntime

  $env:PATH = "$FfmpegBin;$NodeHome;$env:PATH"

  Write-Step 'Instalando las dependencias bloqueadas del repositorio'
  Push-Location -LiteralPath $ProjectRoot
  try {
    & $script:NpmCmd ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci termino con codigo $LASTEXITCODE." }
  } finally {
    Pop-Location
  }

  Write-Step 'Verificando FFmpeg y el modulo de stickers con sonido'
  if (!(Test-FfmpegBin $FfmpegBin)) { throw 'La comprobacion final de FFmpeg/FFprobe fallo.' }
  & $script:NodeExe -e "import('wa-sound-sticker').then(m => { if (typeof m.sendSoundSticker !== 'function') process.exit(2); console.log('wa-sound-sticker: listo') }).catch(e => { console.error(e); process.exit(1) })"
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo importar sendSoundSticker despues de npm ci.' }

  Write-Host "`nInstalacion completada." -ForegroundColor Green
  Write-Host 'Para iniciar el bot, abre INICIAR_YUKI_WINDOWS.bat.' -ForegroundColor Green
} catch {
  Write-Host "`nERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if (Test-Path -LiteralPath $WorkRoot) {
    Remove-Item -LiteralPath $WorkRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
