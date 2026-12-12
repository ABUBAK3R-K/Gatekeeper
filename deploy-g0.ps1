$ErrorActionPreference = 'Stop'
$checkout = Join-Path (Split-Path $PSScriptRoot) 'gatekeeper-ci-7a9ea140'
Set-Location -LiteralPath $checkout
$cli = Join-Path $checkout 'node_modules/.bin/wrangler.cmd'
$env:WRANGLER_SEND_METRICS = 'false'

function Run-Wrangler([string[]]$Arguments) {
    $lines = & $cli @Arguments | Tee-Object -Variable captured | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Wrangler failed during $($Arguments[0])." }
    return ($captured -join [Environment]::NewLine)
}

$privateConfig = 'apps/gateway/wrangler.deploy.jsonc'
$originConfig = 'examples/demo-upstream/wrangler.deploy.jsonc'
$stateDir = '.wrangler/g0-smoke'
[void][IO.Directory]::CreateDirectory((Join-Path $checkout $stateDir))
$state = Join-Path $stateDir 'suffix.txt'
if (!(Test-Path -LiteralPath $state)) {
    [IO.File]::WriteAllText((Join-Path $checkout $state), [guid]::NewGuid().ToString('N').Substring(0,10))
}
$suffix = (Get-Content -Raw $state).Trim()
if ($suffix -notmatch '^[a-f0-9]{10}$') { throw 'Invalid local deployment suffix.' }
$dbName = "gatekeeper-g0-$suffix"
$gateway = "gatekeeper-gateway-$suffix"
$origin = "gatekeeper-demo-$suffix"
$identity = Run-Wrangler @('whoami')
if ($identity -match 'not authenticated') {
    $null = Run-Wrangler @('login')
    $identity = Run-Wrangler @('whoami')
}
Write-Host 'Select the Workers Free account shown above. Its ID is visible in the account table.'
$account = (Read-Host 'Account ID for the Workers Free account').Trim()
if ($account -notmatch '^[0-9a-fA-F]{32}$' -or !$identity.Contains($account)) {
    throw 'The selected ID did not match an authenticated account.'
}
$env:CLOUDFLARE_ACCOUNT_ID = $account
$listing = & $cli d1 list --json
if ($LASTEXITCODE) { throw 'Could not list D1 databases.' }
$db = @(($listing -join "`n" | ConvertFrom-Json) | Where-Object name -eq $dbName)
if (!$db.Count) {
    $null = Run-Wrangler @('d1','create',$dbName)
    $listing = & $cli d1 list --json
    if ($LASTEXITCODE) { throw 'Could not verify the new database.' }
    $db = @(($listing -join "`n" | ConvertFrom-Json) | Where-Object name -eq $dbName)
}
if ($db.Count -ne 1 -or !([guid]::TryParse([string]$db[0].uuid,[ref]([guid]::Empty)))) {
    throw 'Could not identify the dedicated G0 database.'
}
$cfg = (Get-Content 'apps/gateway/wrangler.jsonc' | Where-Object { $_ -notmatch '^\s*//' }) -join "`n" | ConvertFrom-Json
$cfg.name = $gateway
$cfg.services[0].service = $origin
$cfg.d1_databases[0].database_name = $dbName
$cfg.d1_databases[0].database_id = $db[0].uuid
$cfg | ConvertTo-Json -Depth 8 | Set-Content -Encoding ascii $privateConfig
$originCfg = Get-Content 'examples/demo-upstream/wrangler.jsonc' -Raw | ConvertFrom-Json
$originCfg.name = $origin
$originCfg | ConvertTo-Json | Set-Content -Encoding ascii $originConfig
$null = Run-Wrangler @('d1','migrations','apply','DB','--remote','--config',$privateConfig)
$null = Run-Wrangler @('d1','execute','DB','--remote','--file','seeds/demo.sql','--config',$privateConfig)
$null = Run-Wrangler @('deploy','--config',$originConfig)
$publicConfig = 'apps/gateway/.wrangler/g0-public.json'
# Wrangler resolves paths relative to the config file.
[void][IO.Directory]::CreateDirectory((Join-Path $checkout 'apps/gateway/.wrangler'))
$cfg.main = '../src/index.ts'
$cfg.d1_databases[0].migrations_dir = '../../../migrations'
$cfg.workers_dev = $true
$cfg | ConvertTo-Json -Depth 8 | Set-Content -Encoding ascii $publicConfig
Write-Host "Recovery if interrupted: from $checkout run node_modules\.bin\wrangler.cmd deploy --config $privateConfig"
$report = @()
try {
    $output = Run-Wrangler @('deploy','--config',$publicConfig)
    $url = [regex]::Match($output, ('https://' + [regex]::Escape($gateway) + '\.[a-zA-Z0-9-]+\.workers\.dev')).Value
    if (!$url) { throw 'Gateway deployment URL missing from Wrangler output.' }
    foreach ($path in '/health','/g/demo/products') {
        $r = $null
        for ($attempt = 1; $attempt -le 4; $attempt++) {
            try {
                $r = Invoke-WebRequest -UseBasicParsing -Uri ($url+$path) -TimeoutSec 8 -MaximumRedirection 0 -UserAgent 'Gatekeeper-G0-Smoke/1.0'
                break
            } catch { if ($attempt -eq 4) { throw }; Start-Sleep 2 }
        }
        $json = $r.Content | ConvertFrom-Json
        if ($r.StatusCode -ne 200) { throw "Unexpected status for $path." }
        if ($path -eq '/health' -and $json.status -ne 'ok') { throw 'Unexpected health response.' }
        if ($path -eq '/g/demo/products' -and ($json.fixture -ne $true -or $json.products[0].id -ne 'demo-1')) { throw 'Unexpected fixture response.' }
        $report += "$path HTTP 200, expected JSON verified"
    }
} finally {
    $null = Run-Wrangler @('deploy','--config',$privateConfig)
    Write-Host 'Private gateway configuration redeployed.'
}
$report += "Private configuration redeployed at $([DateTime]::UtcNow.ToString('o'))"
$report | Tee-Object -FilePath (Join-Path $stateDir 'smoke-result.txt')
