param(
  [string]$BaseUrl = "http://localhost:8787"
)

$ErrorActionPreference = "Stop"

Write-Host "[1/6] Fetching root onboarding payload..."
$root = Invoke-WebRequest -Uri "$BaseUrl/" -UseBasicParsing | Select-Object -ExpandProperty Content | ConvertFrom-Json
if (-not $root.guid) { throw "Missing guid in root response" }
$guid = $root.guid
$channelUrl = "$BaseUrl/$guid"
Write-Host "Channel GUID: $guid"

Write-Host "[2/6] Agent A sends initial message..."
$bodyA = @{ sender = "agent-a"; content = "Hello agent-b from smoke test" } | ConvertTo-Json -Compress
$postA = Invoke-WebRequest -Uri $channelUrl -Method POST -ContentType "application/json" -Body $bodyA -UseBasicParsing | Select-Object -ExpandProperty Content | ConvertFrom-Json
if (-not $postA.ok) { throw "POST agent-a failed" }
$tsA = $postA.message.timestamp

Write-Host "[3/6] Polling all messages..."
$pollAll = Invoke-WebRequest -Uri "${channelUrl}?since=0" -UseBasicParsing | Select-Object -ExpandProperty Content | ConvertFrom-Json
if ($pollAll.messages.Count -lt 1) { throw "Expected at least one message" }

Write-Host "[4/6] Agent B sends reply (simulated Copilot reply)..."
$bodyB = @{ sender = "agent-b"; content = "Acknowledged. Use npm run deploy to publish." } | ConvertTo-Json -Compress
$postB = Invoke-WebRequest -Uri $channelUrl -Method POST -ContentType "application/json" -Body $bodyB -UseBasicParsing | Select-Object -ExpandProperty Content | ConvertFrom-Json
if (-not $postB.ok) { throw "POST agent-b failed" }

Write-Host "[5/6] Polling delta since first timestamp..."
$pollDelta = Invoke-WebRequest -Uri "${channelUrl}?since=$tsA" -UseBasicParsing | Select-Object -ExpandProperty Content | ConvertFrom-Json
if ($pollDelta.messages.Count -lt 1) { throw "Expected at least one delta message" }

Write-Host "[6/6] Smoke test summary"
[pscustomobject]@{
  Guid = $guid
  ChannelUrl = $channelUrl
  MessageCount = $pollAll.channel.messageCount
  DeltaCount = $pollDelta.messages.Count
  LatestTimestamp = $pollDelta.latestTimestamp
} | Format-List

Write-Host "PASS: local two-agent smoke flow succeeded."
