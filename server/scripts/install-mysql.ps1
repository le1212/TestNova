<#
  Install MySQL 8 on Windows from the official ZIP package (fully scripted).

  Why ZIP instead of the MSI: the MSI is largely interactive and gives less
  control over my.ini, data directory and timezone. ZIP + --initialize-insecure
  is deterministic and repeatable.

  Timezone decision (important): this application stores local wall-clock
  timestamps (SQLite datetime('now','localtime')). MySQL must therefore run
  with default-time-zone='+08:00' so migrated values keep the same meaning.
  Do NOT switch to UTC without converting existing data first.

  Usage (elevated PowerShell):
    .\install-mysql.ps1 -RootPassword '<strong>' -AppPassword '<strong>'
  Optional: -InstallRoot C:\mysql -Version 8.0.40 -Port 3306 -DbName tcm
            -AppUser tcm_app -AllowHost '192.168.%'

  Secrets are passed as parameters and never written to disk.
#>
param(
  # Passwords come from the environment so they never appear in the remote
  # process command line (which is readable by other administrators).
  [string]$RootPassword = $env:TCM_ROOT_PWD,
  [string]$AppPassword = $env:TCM_APP_PWD,
  [string]$InstallRoot = 'C:\mysql',
  [string]$Version = '8.0.44',
  [int]$Port = 3306,
  [string]$DbName = 'tcm',
  [string]$AppUser = 'tcm_app',
  [string]$AllowHost = '192.168.%'
)

if (-not $RootPassword -or -not $AppPassword) {
  throw 'RootPassword/AppPassword required via arguments or TCM_ROOT_PWD/TCM_APP_PWD.'
}

$ErrorActionPreference = 'Stop'
# Progress bars serialize to stderr and slow downloads down considerably.
$ProgressPreference = 'SilentlyContinue'
$serviceName = 'MySQL80'
$baseDir = Join-Path $InstallRoot "mysql-$Version-winx64"
$dataDir = Join-Path $InstallRoot 'data'
$myIni = Join-Path $InstallRoot 'my.ini'
$zip = Join-Path $InstallRoot "mysql-$Version-winx64.zip"

function Write-Step([string]$Message) {
  Write-Host "[mysql-install] $Message"
}

# 1. Refuse to touch an existing installation: reinstalling over a live data
#    directory is how test databases get destroyed.
if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
  throw "Service '$serviceName' already exists; refusing to reinstall."
}
if (Test-Path $baseDir) {
  throw "$baseDir already exists; refusing to overwrite."
}

# 2. MySQL 8 needs the VC++ 2019 x64 runtime; fail early with a clear message.
$vcRuntime = Join-Path $env:SystemRoot 'System32\vcruntime140_1.dll'
if (-not (Test-Path $vcRuntime)) {
  throw 'VC++ 2019 Redistributable (x64) is required. Install it, then rerun this script.'
}

# 3. Download: official CDN first (the dev.mysql.com /get/ path 403s without a
#    browser session; mirrors prune old 8.0 patch releases). An already uploaded
#    archive is preferred so a slow server link can be bypassed.
New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
$urls = @(
  "https://cdn.mysql.com/Downloads/MySQL-8.0/mysql-$Version-winx64.zip",
  "https://dev.mysql.com/get/Downloads/MySQL-8.0/mysql-$Version-winx64.zip"
)
$downloaded = $false
if (Test-Path $zip) {
  Write-Step "using pre-uploaded archive $zip"
  $downloaded = $true
} else {
  foreach ($url in $urls) {
    try {
      Write-Step "downloading $url"
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 1800 -Headers @{ 'User-Agent' = 'Mozilla/5.0' }
      $downloaded = $true
      break
    } catch {
      Write-Step "download failed: $($_.Exception.Message)"
    }
  }
}
if (-not $downloaded) {
  throw 'All download sources failed; download the ZIP manually into the install root.'
}
# A truncated archive fails later in confusing ways; check size up front.
if ((Get-Item $zip).Length -lt 200MB) {
  throw "Archive looks truncated: $zip"
}

# 4. Extract with .NET (Expand-Archive is very slow on a ~250 MB archive).
Write-Step 'extracting'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $InstallRoot)

# 5. my.ini: utf8mb4 everywhere, local timezone, bounded connection count.
$forwardBase = $baseDir -replace '\\', '/'
$forwardData = $dataDir -replace '\\', '/'
$forwardRoot = $InstallRoot -replace '\\', '/'
$ini = @"
[mysqld]
port=$Port
basedir=$forwardBase
datadir=$forwardData
bind-address=0.0.0.0
character-set-server=utf8mb4
collation-server=utf8mb4_0900_ai_ci
default-time-zone='+08:00'
max_connections=200
innodb_buffer_pool_size=512M
log-error=$forwardRoot/mysql-error.log

[client]
port=$Port
default-character-set=utf8mb4
"@
Set-Content -LiteralPath $myIni -Value $ini -Encoding ASCII

# 6. Initialize an empty data directory (root has no password yet).
Write-Step 'initializing data directory'
$mysqld = Join-Path $baseDir 'bin\mysqld.exe'
& $mysqld --defaults-file=$myIni --initialize-insecure --console
if ($LASTEXITCODE -ne 0) {
  throw "mysqld --initialize-insecure failed (exit $LASTEXITCODE); see $forwardRoot/mysql-error.log"
}

# 7. Register the service and wait until the port actually accepts connections.
Write-Step 'registering service'
& $mysqld --install $serviceName --defaults-file=$myIni
if ($LASTEXITCODE -ne 0) {
  throw "mysqld --install failed (exit $LASTEXITCODE)"
}
Start-Service -Name $serviceName
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
  if (Test-NetConnection -ComputerName 127.0.0.1 -Port $Port -InformationLevel Quiet -WarningAction SilentlyContinue) {
    break
  }
  Start-Sleep -Seconds 2
}

# 8. Set the root password, create the database and a least-privilege app user.
#    Two host entries are required: MySQL resolves 127.0.0.1 connections to
#    'localhost', which never matches a '192.168.%' account, so server-side
#    maintenance would fail without the localhost twin.
#    DDL rights (CREATE/ALTER/DROP/INDEX) are needed because the application
#    owns its schema and runs migrations; TRIGGER covers the RAG dirty-queue
#    triggers.
Write-Step 'provisioning database and users'
$mysql = Join-Path $baseDir 'bin\mysql.exe'
$sql = @"
ALTER USER 'root'@'localhost' IDENTIFIED BY '$RootPassword';
CREATE DATABASE IF NOT EXISTS $DbName CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS '$AppUser'@'$AllowHost' IDENTIFIED BY '$AppPassword';
CREATE USER IF NOT EXISTS '$AppUser'@'localhost' IDENTIFIED BY '$AppPassword';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES, TRIGGER ON $DbName.* TO '$AppUser'@'$AllowHost';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES, TRIGGER ON $DbName.* TO '$AppUser'@'localhost';
FLUSH PRIVILEGES;
"@
$sql | & $mysql -u root --skip-password
if ($LASTEXITCODE -ne 0) {
  throw 'Failed to provision database/users.'
}

# 9. Firewall: allow the port so the backend on the LAN can reach it.
Write-Step 'opening firewall port'
if (-not (Get-NetFirewallRule -DisplayName 'MySQL 3306' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName 'MySQL 3306' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
}

# 10. Verify with the app account (not root) so the grant is proven.
Write-Step 'verifying app account'
& $mysql -u $AppUser -p"$AppPassword" -h 127.0.0.1 -P $Port -e "SELECT VERSION() AS version, @@character_set_server AS charset, @@collation_server AS collation, @@time_zone AS tz;"
if ($LASTEXITCODE -ne 0) {
  throw 'App account verification failed.'
}

$zipMb = [math]::Round((Get-Item $zip).Length / 1MB, 1)
Write-Step 'done'
Write-Host "version   = $Version"
Write-Host "basedir   = $baseDir"
Write-Host "datadir   = $dataDir"
Write-Host "port      = $Port"
Write-Host "database  = $DbName"
Write-Host "app_user  = $AppUser@$AllowHost"
Write-Host "zip_size  = $zipMb MB (keep it if the server has no internet for rebuilds)"
