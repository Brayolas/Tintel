param(
    [switch]$SkipTestsAndBuild,
    [switch]$PruneOldBackups,
    [int]$KeepBackups = 5,
    [switch]$SyncPrivateToGDrive
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root

function Assert-ExitCode {
    param([string]$StepName)
    if ($LASTEXITCODE -ne 0) {
        throw "Fallo en '$StepName' (codigo de salida: $LASTEXITCODE)."
    }
}

# 1. Mostrar versiones actuales para verificacion de alineacion
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$gradlePath = Join-Path $root 'android\app\build.gradle'
$androidVersionName = 'N/A'
$androidVersionCode = 'N/A'
if (Test-Path $gradlePath) {
    $gradleContent = Get-Content $gradlePath -Raw
    if ($gradleContent -match 'versionName\s+"([^"]+)"') { $androidVersionName = $Matches[1] }
    if ($gradleContent -match 'versionCode\s+(\d+)') { $androidVersionCode = $Matches[1] }
}
Write-Host "=== Tintel Release & Backup (Windows) ==="
Write-Host "package.json version : $($pkg.version)"
Write-Host "Android versionName  : $androidVersionName (versionCode $androidVersionCode)"

# 2. Pruebas unitarias y build de produccion
if (-not $SkipTestsAndBuild) {
    Write-Host "`n[1/5] Ejecutando npm test..."
    npm test
    Assert-ExitCode 'npm test'

    Write-Host "`n[2/5] Ejecutando npm run build..."
    npm run build
    Assert-ExitCode 'npm run build'
} else {
    Write-Host "`n[1-2/5] Omitiendo npm test y npm run build (-SkipTestsAndBuild)."
}

# 3. Empaquetado Windows (NSIS + Portable)
Write-Host "`n[3/5] Ejecutando npx electron-builder --win --x64..."
npx electron-builder --win --x64
Assert-ExitCode 'electron-builder'

$exeInstaller = Join-Path $root 'release\Tintel.exe'
$exePortable = Join-Path $root 'release\Tintel-Portable.exe'
$exeUnpacked = Join-Path $root 'release\win-unpacked\Tintel.exe'

foreach ($artifact in @($exeInstaller, $exePortable, $exeUnpacked)) {
    if (-not (Test-Path $artifact)) {
        throw "No se encontro el ejecutable esperado: $artifact"
    }
}

# 4. Respaldo independiente en backups/Tintel_Backup_YYYY-MM-DD_HH-mm/
Write-Host "`n[4/5] Generando respaldo independiente en backups/..."
$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm'
$backupDir = Join-Path $root "backups\Tintel_Backup_$stamp"
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

$zipDest = Join-Path $backupDir "Tintel_Backup_$stamp.zip"
$excludeList = @(
    'node_modules',
    'release',
    'backups',
    'data',
    '.git',
    'dist',
    'android',
    'reportes',
    'REPORTES',
    'evidence',
    'tintel-oauth*.local.json',
    '.env',
    '.env.local',
    '*.keystore',
    '*.jks',
    '*.tmp'
)

$srcItems = Get-ChildItem -Path $root -Force -Exclude $excludeList
if (Test-Path $zipDest) { Remove-Item $zipDest -Force }
Compress-Archive -Path $srcItems.FullName -DestinationPath $zipDest -Force

# Validacion estricta de cero secretos o carpeta data/ en el .zip
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipArchive = [System.IO.Compression.ZipFile]::OpenRead($zipDest)
try {
    $sensitiveEntries = @()
    foreach ($entry in $zipArchive.Entries) {
        $name = $entry.FullName -replace '\\', '/'
        if (
            $name -match '(^|/)tintel-oauth[^/]*\.local\.json$' -or
            $name -match '(^|/)\.env(\.local)?$' -or
            $name -match '\.(keystore|jks)$' -or
            $name -match '^data/'
        ) {
            $sensitiveEntries += $name
        }
    }
} finally {
    $zipArchive.Dispose()
}

if ($sensitiveEntries.Count -gt 0) {
    Remove-Item $zipDest -Force
    throw "Se detectaron archivos sensibles dentro del ZIP ($($sensitiveEntries -join ', ')). ZIP eliminado."
}
Write-Host "Validacion de seguridad ZIP: SECRET_ENTRIES_IN_ZIP=0"

Copy-Item -Path $exeInstaller, $exePortable -Destination $backupDir -Force

# 5. Reporte final y rotacion opcional
Write-Host "`n[5/5] Resumen de artefactos generados:"
foreach ($file in @($exeInstaller, $exePortable, $exeUnpacked, $zipDest, (Join-Path $backupDir 'Tintel.exe'), (Join-Path $backupDir 'Tintel-Portable.exe'))) {
    $info = Get-Item $file
    $sizeMb = [Math]::Round($info.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB) [{2}]" -f $info.FullName, $sizeMb, $info.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))
}

$tintelBackups = Get-ChildItem -Path (Join-Path $root 'backups') -Directory -Filter 'Tintel_Backup_*' | Sort-Object Name -Descending
if ($tintelBackups.Count -gt $KeepBackups) {
    $excess = $tintelBackups | Select-Object -Skip $KeepBackups
    if ($PruneOldBackups) {
        Write-Host "`nRotando respaldos antiguos (conservando los ultimos $KeepBackups):"
        foreach ($oldDir in $excess) {
            Write-Host "  - Eliminando $($oldDir.FullName)"
            Remove-Item -Path $oldDir.FullName -Recurse -Force
        }
    } else {
        Write-Host "`nAviso: Existen $($tintelBackups.Count) carpetas Tintel_Backup_* en backups/. Puedes pasar -PruneOldBackups para conservar solo las ultimas $KeepBackups."
    }
}

if ($SyncPrivateToGDrive) {
    $gdriveScript = Join-Path $root '.agents\scripts\backup-private-to-gdrive.ps1'
    if (Test-Path $gdriveScript) {
        Write-Host "`nEjecutando hook local de respaldo privado..."
        & $gdriveScript
    }
}

Write-Host "`nSiguiente paso manual: agregar la entrada cronologica al inicio de backups\REGISTRO_DE_CAMBIOS.md."
