param(
  [switch]$UseExistingConfiguration,
  [switch]$StartFreshProject
)

$ErrorActionPreference = "Stop"

$backendDirectory = Split-Path -Parent $PSScriptRoot
$repositoryRoot = Split-Path -Parent $backendDirectory
$envPath = Join-Path $backendDirectory ".env.test"
$manifestPath = Join-Path $backendDirectory ".test-environment.manifest.json"
$composeFile = Join-Path $repositoryRoot "infrastructure\docker\docker-compose.test.yml"

if ($UseExistingConfiguration -and $StartFreshProject) {
  throw "Choose either -UseExistingConfiguration or -StartFreshProject, not both."
}

$previousManifestPath = $null
$previousAttemptManifest = $null
if ($UseExistingConfiguration -and (Test-Path $manifestPath)) {
  $existingManifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
  $previousAttemptManifest = $existingManifest.previousAttemptManifest
}
if (Test-Path $envPath) {
  if ($StartFreshProject) {
    $previousValues = @{}
    Get-Content $envPath | ForEach-Object {
      if ($_ -match '^([^#=]+)=(.*)$') {
        $previousValues[$matches[1]] = $matches[2]
      }
    }
    $previousProject = $previousValues["CHORE_TEST_DOCKER_PROJECT"]
    if (-not $previousProject -or -not $previousProject.StartsWith("chore-a113r-validation-")) {
      throw "Existing backend/.env.test is not a Chore A.11.3-R configuration."
    }
    $previousSuffix = $previousProject.Substring("chore-a113r-validation-".Length)
    $previousManifestPath = Join-Path $backendDirectory (
      ".test-environment.manifest.$previousSuffix.json"
    )
    if ((Test-Path $manifestPath) -and -not (Test-Path $previousManifestPath)) {
      Copy-Item -Path $manifestPath -Destination $previousManifestPath
    }
  } elseif (-not $UseExistingConfiguration) {
    throw "backend/.env.test already exists. It was not overwritten; use -UseExistingConfiguration to resume it or -StartFreshProject to create a new isolated project."
  }
} elseif ($UseExistingConfiguration) {
  throw "backend/.env.test does not exist; omit -UseExistingConfiguration to create a fresh configuration."
}

$dockerVersion = & docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0 -or -not $dockerVersion) {
  throw "Docker Engine is unavailable; no test services were created."
}

function Get-FreeLoopbackPort {
  $listener = [System.Net.Sockets.TcpListener]::new(
    [System.Net.IPAddress]::Parse("127.0.0.1"),
    0
  )
  $listener.Start()
  try {
    return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  } finally {
    $listener.Stop()
  }
}

function Assert-ResourceAbsent {
  param(
    [string]$Kind,
    [string]$Name
  )

  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    $null = & docker $Kind inspect $Name 2>$null
    $inspectExitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousPreference
  }
  if ($inspectExitCode -eq 0) {
    throw "Refusing to reuse existing Docker resource '$Name'. No existing resource was changed."
  }
}

$envValues = @{}
if ((Test-Path $envPath) -and $UseExistingConfiguration) {
  Get-Content $envPath | ForEach-Object {
    if ($_ -match '^([^#=]+)=(.*)$') {
      $envValues[$matches[1]] = $matches[2]
    }
  }
  $project = $envValues["CHORE_TEST_DOCKER_PROJECT"]
  if (-not $project -or -not $project.StartsWith("chore-a113r-validation-")) {
    throw "Existing backend/.env.test does not identify a Chore A.11.3-R test project."
  }
  $network = $envValues["CHORE_TEST_DOCKER_NETWORK"]
  $postgresContainer = $envValues["CHORE_TEST_POSTGRES_CONTAINER"]
  $redisContainer = $envValues["CHORE_TEST_REDIS_CONTAINER"]
  $postgresVolume = $envValues["CHORE_TEST_POSTGRES_VOLUME"]
  $redisVolume = $envValues["CHORE_TEST_REDIS_VOLUME"]
  $postgresPort = $envValues["CHORE_TEST_POSTGRES_PORT"]
  $redisPort = $envValues["CHORE_TEST_REDIS_PORT"]
  $postgresPassword = $envValues["CHORE_TEST_POSTGRES_PASSWORD"]
  $redisPassword = $envValues["CHORE_TEST_REDIS_PASSWORD"]
  if (@($network, $postgresContainer, $redisContainer, $postgresVolume, $redisVolume,
      $postgresPort, $redisPort, $postgresPassword, $redisPassword) -contains $null) {
    throw "Existing backend/.env.test is incomplete; it was not changed."
  }
} else {
  $suffix = (Get-Date -Format "yyyyMMdd") + "-" +
    [guid]::NewGuid().ToString("N").Substring(0, 8)
  $project = "chore-a113r-validation-$suffix"
  $network = "chore-a113r-validation-network-$suffix"
  $postgresContainer = "chore-a113r-postgres-$suffix"
  $redisContainer = "chore-a113r-redis-$suffix"
  $postgresVolume = "chore_a113r_pgdata_$suffix"
  $redisVolume = "chore_a113r_redisdata_$suffix"
  $postgresPort = Get-FreeLoopbackPort
  $redisPort = Get-FreeLoopbackPort
  while ($redisPort -eq $postgresPort) {
    $redisPort = Get-FreeLoopbackPort
  }
  $postgresPassword = [guid]::NewGuid().ToString("N") +
    [guid]::NewGuid().ToString("N")
  $redisPassword = [guid]::NewGuid().ToString("N") +
    [guid]::NewGuid().ToString("N")

  $envLines = @(
    "CHORE_TEST_DOCKER_PROJECT=$project"
    "CHORE_TEST_DOCKER_NETWORK=$network"
    "CHORE_TEST_POSTGRES_CONTAINER=$postgresContainer"
    "CHORE_TEST_REDIS_CONTAINER=$redisContainer"
    "CHORE_TEST_POSTGRES_VOLUME=$postgresVolume"
    "CHORE_TEST_REDIS_VOLUME=$redisVolume"
    "CHORE_TEST_POSTGRES_PORT=$postgresPort"
    "CHORE_TEST_REDIS_PORT=$redisPort"
    "CHORE_TEST_POSTGRES_PASSWORD=$postgresPassword"
    "CHORE_TEST_REDIS_PASSWORD=$redisPassword"
    "RUN_RATE_LIMIT_REDIS_INTEGRATION=1"
  )
  $envLines | Set-Content -Path $envPath -Encoding ascii
}

if (-not $UseExistingConfiguration) {
  foreach ($resource in @(
    @{ Kind = "container"; Name = $postgresContainer }
    @{ Kind = "container"; Name = $redisContainer }
    @{ Kind = "network"; Name = $network }
    @{ Kind = "volume"; Name = $postgresVolume }
    @{ Kind = "volume"; Name = $redisVolume }
  )) {
    Assert-ResourceAbsent -Kind $resource.Kind -Name $resource.Name
  }
}

$composeArgs = @(
  "compose"
  "--project-name"
  $project
  "--env-file"
  $envPath
  "--file"
  $composeFile
)
& docker @composeArgs config --quiet
if ($LASTEXITCODE -ne 0) {
  throw "Test Compose validation failed. No Docker resources were started."
}

& docker @composeArgs up --detach --wait --wait-timeout 90
if ($LASTEXITCODE -ne 0) {
  throw "Test services did not become healthy. Resources were left intact for inspection."
}

$pgReady = & docker exec $postgresContainer pg_isready -U chore_test -d chore_test
if ($LASTEXITCODE -ne 0) {
  throw "PostgreSQL readiness check failed; test resources were left intact."
}
$redisReady = & docker exec $redisContainer sh -lc 'redis-cli --no-auth-warning -a "$REDIS_PASSWORD" ping'
if ($LASTEXITCODE -ne 0 -or $redisReady.Trim() -ne "PONG") {
  throw "Redis readiness check failed; test resources were left intact."
}
if (
  -not (Test-NetConnection 127.0.0.1 -Port ([int]$postgresPort) -InformationLevel Quiet) -or
  -not (Test-NetConnection 127.0.0.1 -Port ([int]$redisPort) -InformationLevel Quiet)
) {
  throw "Test services are not reachable through their localhost-only published ports; resources were left intact."
}

$postgresId = (& docker inspect --format '{{.Id}}' $postgresContainer).Trim()
$redisId = (& docker inspect --format '{{.Id}}' $redisContainer).Trim()
if ($LASTEXITCODE -ne 0) {
  throw "Could not capture test container IDs; resources were left intact."
}

$manifest = [ordered]@{
  createdAt = (Get-Date).ToUniversalTime().ToString("o")
  dockerServerVersion = $dockerVersion
  composeProject = $project
  network = $network
  networkInternal = $false
  previousAttemptManifest = if ($previousManifestPath) {
    [System.IO.Path]::GetFileName($previousManifestPath)
  } else {
    $previousAttemptManifest
  }
  postgres = [ordered]@{
    containerName = $postgresContainer
    containerId = $postgresId
    volume = $postgresVolume
    hostBinding = "127.0.0.1:$postgresPort"
    endpoint = "postgresql://127.0.0.1:$postgresPort/chore_test"
    database = "chore_test"
    user = "chore_test"
    image = "postgres:16"
  }
  redis = [ordered]@{
    containerName = $redisContainer
    containerId = $redisId
    volume = $redisVolume
    hostBinding = "127.0.0.1:$redisPort"
    endpoint = "redis://127.0.0.1:$redisPort/0"
    image = "redis:7"
    dedicatedInstance = $true
  }
  commands = @(
    "docker compose --project-name $project --env-file backend/.env.test --file infrastructure/docker/docker-compose.test.yml config --quiet"
    "docker compose --project-name $project --env-file backend/.env.test --file infrastructure/docker/docker-compose.test.yml up --detach --wait"
    "pnpm --filter backend db:migrate:test"
    "pnpm --filter backend db:check:test"
    "pnpm --filter backend exec vitest run src/modules/auth/auth.routes.test.ts src/modules/auth/auth0-authorization-code-flow.test.ts src/modules/auth/auth0-id-token-verifier.test.ts src/modules/auth-identities/identity-mapping.test.ts src/modules/sessions/session.service.test.ts src/modules/users/users.authorization.test.ts src/plugins/session-auth.test.ts"
    "pnpm --filter backend test"
    "A101_MULTI_PROCESS_TEST=1 pnpm --filter backend exec vitest run src/realtime/socket.multi-instance.integration.test.ts"
    "pnpm --filter backend check-types:test"
    "pnpm build"
    "pnpm check-types"
    "git diff --check"
  )
  verification = [ordered]@{
    composeConfiguration = "PASS"
    containerHealth = "PASS"
    redisConnectivity = "PASS"
    localhostPortBindings = "PASS"
    migrations = "pending"
    tests = "pending"
  }
}
$manifest | ConvertTo-Json -Depth 6 |
  Set-Content -Path $manifestPath -Encoding utf8

Write-Output "Isolated Chore test services are healthy."
Write-Output "Compose project: $project"
Write-Output "PostgreSQL container: $postgresContainer ($postgresId)"
Write-Output "Redis container: $redisContainer ($redisId)"
Write-Output "Network: $network"
Write-Output "Volumes: $postgresVolume, $redisVolume"
Write-Output "Local manifest: backend/.test-environment.manifest.json"
Write-Output "Credentials are stored only in ignored backend/.env.test."
