param(
    [string]$Destination = $(if ($env:TINTEL_GDRIVE_BACKUP_DIR) { $env:TINTEL_GDRIVE_BACKUP_DIR } else { 'G:\Mi unidad\Tintel\Respaldo_Privado' }),
    [switch]$SkipCredentials
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

$driveRoot = Split-Path -Path $Destination -Qualifier
if ($driveRoot -and -not (Test-Path "$driveRoot\")) {
    throw "La unidad de destino '$driveRoot\' no esta disponible. Verifica que Google Drive Desktop este activo."
}

New-Item -ItemType Directory -Force -Path $Destination | Out-Null

function Sync-Directory {
    param(
        [string]$SourceRel,
        [string]$DestRel
    )
    $srcPath = Join-Path $root $SourceRel
    if (-not (Test-Path $srcPath)) { return }
    $dstPath = Join-Path $Destination $DestRel
    New-Item -ItemType Directory -Force -Path $dstPath | Out-Null

    # Robocopy devuelve codigos 0-7 en ejecuciones exitosas
    robocopy $srcPath $dstPath /E /FFT /R:2 /W:2 /NP /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -gt 7) {
        throw "Error de robocopy al sincronizar '$SourceRel' (codigo $LASTEXITCODE)."
    }
    Write-Host "  [OK] Carpeta sincronizada: $SourceRel -> $dstPath"
}

function Sync-SingleFile {
    param(
        [string]$SourcePath,
        [string]$DestDir
    )
    if (-not (Test-Path $SourcePath)) { return }
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
    Copy-Item -Path $SourcePath -Destination $DestDir -Force
    Write-Host "  [OK] Archivo copiado: $(Split-Path -Leaf $SourcePath) -> $DestDir"
}

Write-Host "=== Respaldo Privado de Tintel hacia Google Drive ==="
Write-Host "Origen  : $root"
Write-Host "Destino : $Destination"

# 1. Documentacion interna, reglas, skills y registro de cambios (nunca data/)
Sync-SingleFile -SourcePath (Join-Path $root 'GEMINI.md') -DestDir $Destination
Sync-SingleFile -SourcePath (Join-Path $root 'backups\REGISTRO_DE_CAMBIOS.md') -DestDir (Join-Path $Destination 'backups')
Sync-Directory -SourceRel 'planificacion' -DestRel 'planificacion'
Sync-Directory -SourceRel 'reportes' -DestRel 'reportes'
Sync-Directory -SourceRel '.agents' -DestRel '.agents'

# 2. Credenciales locales y keystores (excluidos del repositorio publico)
if (-not $SkipCredentials) {
    $credDir = Join-Path $Destination 'Credenciales_Locales'
    $oauthFiles = Get-ChildItem -Path $root -File -Filter 'tintel-oauth*.local.json' -ErrorAction SilentlyContinue
    foreach ($f in $oauthFiles) {
        Sync-SingleFile -SourcePath $f.FullName -DestDir $credDir
    }
    $keystores = Get-ChildItem -Path $root -File -Include '*.keystore','*.jks' -ErrorAction SilentlyContinue
    foreach ($k in $keystores) {
        Sync-SingleFile -SourcePath $k.FullName -DestDir $credDir
    }
}

$stampFile = Join-Path $Destination 'ULTIMO_RESPALDO.txt'
Set-Content -Path $stampFile -Value ("Ultimo respaldo automatico: " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8
Write-Host "Respaldo privado completado correctamente."
