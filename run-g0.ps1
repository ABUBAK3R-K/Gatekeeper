$ErrorActionPreference = 'Stop'
$source = $PSScriptRoot
$repository = 'https://github.com/ABUBAK3R-K/Gatekeeper.git'
$files = @(
    '.env.example', '.github/workflows/foundation.yml', '.gitignore',
    'PRD.md', 'architecture.md', 'design.md', 'goal.md', 'README.md',
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json',
    'apps/gateway/package.json', 'apps/gateway/src/index.ts', 'apps/gateway/wrangler.jsonc',
    'examples/demo-upstream/package.json', 'examples/demo-upstream/src/index.ts',
    'examples/demo-upstream/wrangler.jsonc', 'migrations/0001_demo_routes.sql',
    'seeds/demo.sql', 'tests/foundation.mjs', 'tests/foundation.test.mjs'
)

function Run([string]$program, [string[]]$arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program $($arguments -join ' ') failed ($LASTEXITCODE)." }
}

foreach ($file in $files) {
    if (!(Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) {
        throw "Missing foundation file: $file"
    }
}
Run 'git' @('ls-remote', $repository, 'HEAD')
Run 'npm.cmd' @('ping', '--registry=https://registry.npmjs.org', '--fetch-retries=0')
$parent = Split-Path $source
$clone = Join-Path $parent 'gatekeeper-ci'
if (Test-Path -LiteralPath $clone) {
    $clone = Join-Path $parent ("gatekeeper-ci-" + [guid]::NewGuid().ToString('N').Substring(0,8))
}
Run 'git' @('clone', $repository, $clone)
Set-Location -LiteralPath $clone
Write-Host "Working checkout: $clone"
$branch = 'foundation-g0'
$remoteBranch = git branch -r --list "origin/$branch"
if ($remoteBranch) { $branch += '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') }
Run 'git' @('switch', '-c', $branch)
foreach ($file in $files) {
    $dest = Join-Path $clone $file
    [void][IO.Directory]::CreateDirectory((Split-Path $dest))
    Copy-Item -LiteralPath (Join-Path $source $file) -Destination $dest -Force
}

# Recursive workspace scripts also invoke pnpm. Keep the Corepack shim local.
$shim = Join-Path $clone 'node_modules/.bin'
[void][IO.Directory]::CreateDirectory($shim)
Run 'corepack.cmd' @('enable', '--install-directory', $shim, 'pnpm')
$env:Path = "$shim;$env:Path"

Run 'corepack.cmd' @('pnpm', 'install', '--frozen-lockfile')
Run 'corepack.cmd' @('pnpm', 'typecheck')
Run 'corepack.cmd' @('pnpm', 'test')
Run 'corepack.cmd' @('pnpm', 'build')
Run 'git' (@('add', '--') + $files)
Run 'git' @('diff', '--cached', '--stat')
& git diff --cached --quiet
if ($LASTEXITCODE -eq 1) {
    Run 'git' @('commit', '-m', 'Implement and verify Gatekeeper G0 foundation')
} elseif ($LASTEXITCODE -ne 0) {
    throw 'Could not read the staged changes.'
}
Run 'git' @('push', '-u', 'origin', $branch)
