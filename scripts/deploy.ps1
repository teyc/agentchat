param(
  [string]$Environment = "",
  [switch]$SkipTypecheck,
  [switch]$SkipTest,
  [switch]$SkipLint,
  [switch]$RunSmokeTest,
  [switch]$SkipAuthCheck,
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..")

function Invoke-Step {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Name,
    [Parameter(Mandatory = $true)]
    [scriptblock]$Action
  )

  Write-Host "`n==> $Name" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "Step failed: $Name (exit code $LASTEXITCODE)"
  }
}

function Get-DeployArgs {
  param([string]$EnvName)
  $args = @("wrangler", "deploy")
  if ($EnvName -and $EnvName.Trim() -ne "") {
    $args += @("--env", $EnvName.Trim())
  }
  return ,$args
}

Push-Location $repoRoot
try {
  Write-Host "Repository root: $repoRoot" -ForegroundColor DarkGray

  if (-not $SkipAuthCheck) {
    if ($env:CLOUDFLARE_API_TOKEN) {
      Write-Host "Cloudflare API token detected in environment; skipping interactive auth check." -ForegroundColor DarkGray
    }
    else {
      Invoke-Step -Name "Validate Wrangler authentication" -Action {
        & npx wrangler whoami
      }
    }
  }

  if (-not $SkipTypecheck) {
    Invoke-Step -Name "Typecheck" -Action {
      & npm run typecheck
    }
  }
  else {
    Write-Host "Skipping typecheck." -ForegroundColor Yellow
  }

  if (-not $SkipTest) {
    Invoke-Step -Name "Unit tests" -Action {
      & npm test
    }
  }
  else {
    Write-Host "Skipping tests." -ForegroundColor Yellow
  }

  if (-not $SkipLint) {
    Invoke-Step -Name "Lint" -Action {
      & npm run lint
    }
  }
  else {
    Write-Host "Skipping lint." -ForegroundColor Yellow
  }

  if ($RunSmokeTest) {
    $smokePath = Join-Path $repoRoot "scripts/local-two-agent-smoke.ps1"
    if (-not (Test-Path $smokePath)) {
      throw "Smoke test script not found: $smokePath"
    }

    Write-Host "Smoke test requires a running local Wrangler dev server on http://localhost:8787" -ForegroundColor DarkGray
    Invoke-Step -Name "Local two-agent smoke test" -Action {
      & pwsh -File $smokePath
    }
  }

  $deployArgs = Get-DeployArgs -EnvName $Environment
  $deployCmdText = "npx " + ($deployArgs -join " ")

  if ($DryRun) {
    Write-Host "`nDRY RUN complete. Deployment command would be:" -ForegroundColor Green
    Write-Host $deployCmdText -ForegroundColor Green
    exit 0
  }

  Invoke-Step -Name "Deploy to Cloudflare Workers" -Action {
    & npx @deployArgs
  }

  Write-Host "`nDeployment finished successfully." -ForegroundColor Green
}
finally {
  Pop-Location
}
