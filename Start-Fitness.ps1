param(
    [string]$ProjectPath = 'C:\Projects\fitness-tracker',
    [string]$EnvFile = ''
)

# Windows PowerShell 5.1 / PowerShell 7; Node.js 22+.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$oldLocation = Get-Location
# Do not let stale connection settings override the local .env file.
$configNames = @('DATABASE_URL','PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGPASSFILE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','PGSSLMODE','PGSSLROOTCERT','PGSSLCERT','PGSSLKEY','PGCONNECT_TIMEOUT','PGCLIENTENCODING','HOST','PORT','PUBLIC_ORIGIN','SMTP_URL','MAIL_FROM')
$saved = @{}
foreach ($name in $configNames) {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    $root = (Resolve-Path -LiteralPath $ProjectPath).Path
    $backend = Join-Path $root 'backend'
    if (-not (Test-Path -LiteralPath (Join-Path $backend 'server.mjs') -PathType Leaf)) {
        throw 'Не найден backend\server.mjs. Проверьте -ProjectPath.'
    }
    if (-not $EnvFile) {
        $backendEnv = Join-Path $backend '.env'
        $rootEnv = Join-Path $root '.env'
        if ((Test-Path -LiteralPath $backendEnv -PathType Leaf) -and (Test-Path -LiteralPath $rootEnv -PathType Leaf)) {
            Write-Host 'Найдены два файла .env. Используется backend\.env; другой можно выбрать через -EnvFile.' -ForegroundColor Yellow
        }
        if (Test-Path -LiteralPath $backendEnv -PathType Leaf) { $EnvFile = $backendEnv }
        elseif (Test-Path -LiteralPath $rootEnv -PathType Leaf) { $EnvFile = $rootEnv }
        else { throw 'Не найден .env в backend или корне проекта.' }
    } elseif (-not [IO.Path]::IsPathRooted($EnvFile)) {
        $EnvFile = Join-Path $root $EnvFile
    }
    $envPath = (Resolve-Path -LiteralPath $EnvFile).Path
    if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) { throw 'Путь -EnvFile должен указывать на файл.' }
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Node.js не найден в PATH.' }
    $version = & node.exe -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or [int]($version.Split('.')[0]) -lt 22) { throw 'Требуется Node.js 22 или новее.' }
    if (-not (Test-Path -LiteralPath (Join-Path $backend 'node_modules\pg') -PathType Container)) {
        throw 'Не установлены зависимости backend. Из корня проекта выполните npm.cmd ci --prefix backend.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root 'frontend\dist\index.html') -PathType Leaf)) {
        throw 'Нет сборки frontend. Выполните npm.cmd ci --prefix frontend и npm.cmd run build --prefix frontend.'
    }

    foreach ($name in $configNames) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
    Set-Location -LiteralPath $backend
    $envArg = "--env-file=$envPath"
    Write-Host "Конфигурация: $envPath" -ForegroundColor Cyan
    Write-Host 'Проверка подключения к PostgreSQL...' -ForegroundColor Cyan

    # Same connection configuration as the Express server. Read-only check.
    $check = 'const {Pool}=require(''pg''); (async()=>{if(!process.env.DATABASE_URL && (!process.env.PGUSER || !process.env.PGDATABASE)){console.error(''Set DATABASE_URL or PGUSER and PGDATABASE in .env'');process.exitCode=1;return;} const pool=new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:4000});try{const r=await pool.query(''SELECT current_database() AS db, current_user AS usr'');console.log(''PostgreSQL OK: ''+r.rows[0].db+'' / ''+r.rows[0].usr); }catch(e){console.error(''PostgreSQL ERROR: ''+(e.code||''UNKNOWN'')+'' - ''+e.message);process.exitCode=1;}finally{await pool.end();}})().catch(e=>{console.error(''PostgreSQL configuration error: ''+e.message);process.exitCode=1;});'
    & node.exe $envArg -e $check
    if ($LASTEXITCODE -ne 0) { throw 'Проверка PostgreSQL не пройдена. Сервер не запущен.' }

    Write-Host 'Запуск Fitness Tracker. API-логи выводятся в это окно. Остановка: Ctrl+C.' -ForegroundColor Green
    & node.exe $envArg server.mjs --local-journal
    if ($LASTEXITCODE -ne 0) { throw "Backend завершился с кодом $LASTEXITCODE." }
} finally {
    Set-Location -LiteralPath $oldLocation.Path
    foreach ($name in $configNames) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
}
