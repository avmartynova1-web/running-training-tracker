$ErrorActionPreference = 'Stop'
$taskProjectRoot = Split-Path -Parent $PSScriptRoot
$taskArtifactDirectory = Join-Path $taskProjectRoot 'artifacts'
New-Item -ItemType Directory -Path $taskArtifactDirectory -Force | Out-Null
$taskArchivePath = Join-Path $taskArtifactDirectory 'running-training-tracker.tar.gz'
$taskArchiveInputs = @(
    'client', 'server', 'shared', 'public', 'migrations', 'scripts', 'docs', 'tests', '.github',
    'README.md', 'Dockerfile', 'compose.yaml', 'Caddyfile', '.dockerignore', '.gitignore', '.env.example',
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'index.html', 'vite.config.ts',
    'tsconfig.json', 'tsconfig.server.json', 'playwright.config.ts', '.gitattributes', '.editorconfig',
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md'
)
foreach ($taskDesignFile in @('DESIGN.md')) {
    if (Test-Path -LiteralPath (Join-Path $taskProjectRoot $taskDesignFile)) {
        $taskArchiveInputs += $taskDesignFile
    }
}
Push-Location -LiteralPath $taskProjectRoot
try {
    & tar --exclude=public/ocr -czf $taskArchivePath @taskArchiveInputs
    if ($LASTEXITCODE -ne 0) { throw 'Could not create release archive.' }
    $taskEntries = & tar -tzf $taskArchivePath
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify release archive.' }
    foreach ($taskEntry in $taskEntries) {
        if ($taskEntry -match '^(?:\./)?(?:\.env$|data/|backups/|node_modules/|\.git/|\.pnpm-store/)') {
            throw "Unexpected private or generated file in release: $taskEntry"
        }
    }
    $taskArchiveHash = (Get-FileHash -LiteralPath $taskArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$taskArchivePath.sha256" -Value "$taskArchiveHash  running-training-tracker.tar.gz" -Encoding ascii
    Get-Item -LiteralPath $taskArchivePath | Select-Object FullName, Length
} finally {
    Pop-Location
}
