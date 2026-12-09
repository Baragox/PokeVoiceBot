#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ProjectDir = (Join-Path $env:USERPROFILE 'Downloads\voice-plays-gba')
)

$ErrorActionPreference = 'Stop'

# Use Node's .env loader so the origin matches the bot's effective settings.
$checkOrigin = @'
import { createServer } from 'node:net';

const host = process.env.WATCH_BIND || '127.0.0.1';
const port = Number(process.env.WATCH_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Set WATCH_PORT to a port number from 1 to 65535.');
    process.exit(1);
}

const server = createServer();
server.once('error', error => {
    const message = error.code === 'EADDRINUSE'
        ? `Viewer port ${port} is in use. Stop the old bot or preview before starting this launcher.`
        : `Could not bind the viewer: ${error.message}`;
    console.error(message);
    process.exitCode = 1;
});
server.listen(port, host, () => {
    let { address } = server.address();
    if (address === '0.0.0.0') address = '127.0.0.1';
    if (address === '::') address = '::1';
    if (address.includes(':')) address = `[${address}]`;
    server.close(() => console.log(`http://${address}:${port}`));
});
'@

# Stage the edit beside .env so PowerShell can replace the original atomically.
$stageEnv = @'
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const [url, stagePath] = process.argv.slice(1);
const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(readFileSync('.env'));
const previous = parseEnv(original);
delete previous.WATCH_PUBLIC_URL;

function hasOnlyNewUrl(contents) {
    const parsed = parseEnv(contents);
    if (parsed.WATCH_PUBLIC_URL !== url) return false;
    delete parsed.WATCH_PUBLIC_URL;
    return Object.keys(parsed).length === Object.keys(previous).length &&
        Object.entries(previous).every(([key, value]) => parsed[key] === value);
}

let updated = original.replace(
    /^([ \t]*(?:export[ \t]+)?WATCH_PUBLIC_URL[ \t]*=)[^\r\n]*/gm, '$1' + url
);
if (!hasOnlyNewUrl(updated)) {
    // A missing key or a multiline value can be handled by a final assignment.
    const lineEnd = original.includes('\r\n') ? '\r\n' : '\n';
    const separator = original && !original.endsWith('\n') ? lineEnd : '';
    updated = original + separator + 'WATCH_PUBLIC_URL=' + url + lineEnd;
}
if (!hasOnlyNewUrl(updated)) {
    console.error('Could not update WATCH_PUBLIC_URL safely. Check the formatting of .env.');
    process.exit(1);
}

writeFileSync(stagePath, updated, { flag: 'wx', mode: 0o600 });
'@

$tunnelProcess = $null
$logDir = $null
$envStage = $null
$launcherLock = $null
$locked = $false
$inProject = $false
$originalUrl = [Environment]::GetEnvironmentVariable('WATCH_PUBLIC_URL', 'Process')

try {
    if (!(Test-Path -LiteralPath $ProjectDir -PathType Container)) {
        throw "Game folder not found at $ProjectDir. Use -ProjectDir to specify its location."
    }
    Push-Location -LiteralPath $ProjectDir
    $inProject = $true
    if (!(Test-Path -LiteralPath 'package.json' -PathType Leaf) -or
        !(Test-Path -LiteralPath '.env' -PathType Leaf)) {
        throw "Expected package.json and .env in $($PWD.Path)."
    }

    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue
    $cloudflared = Get-Command cloudflared.exe -CommandType Application -ErrorAction SilentlyContinue
    if (!$node -or !$npm -or !$cloudflared) {
        throw 'This launcher needs node.exe, npm.cmd, and cloudflared.exe on PATH. Open a fresh PowerShell window if you just installed them.'
    }

    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $projectBytes = [Text.Encoding]::UTF8.GetBytes($PWD.ProviderPath.ToUpperInvariant())
        $projectKey = [BitConverter]::ToString($sha.ComputeHash($projectBytes)).Replace('-', '')
    } finally {
        $sha.Dispose()
    }
    $launcherLock = [Threading.Mutex]::new($false, "Global\PokeVoiceBot-$projectKey")
    try {
        $locked = $launcherLock.WaitOne(0)
    } catch [Threading.AbandonedMutexException] {
        $locked = $true
    }
    if (!$locked) {
        throw 'The launcher is already running for this game folder.'
    }

    $origin = & $node.Source --env-file=.env --input-type=module -e $checkOrigin
    if ($LASTEXITCODE -ne 0 -or !$origin) {
        throw 'The viewer cannot start. See the message above.'
    }

    $runId = [Guid]::NewGuid().ToString('N')
    $logDir = Join-Path ([IO.Path]::GetTempPath()) "pokevoice-tunnel-$runId"
    [void][IO.Directory]::CreateDirectory($logDir)
    $stdout = Join-Path $logDir 'cloudflared.out.log'
    $stderr = Join-Path $logDir 'cloudflared.err.log'

    Write-Host "Connecting Cloudflare to $origin ..."
    $tunnelProcess = Start-Process -FilePath $cloudflared.Source -ArgumentList @('tunnel', '--url', $origin) `
        -NoNewWindow -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $tunnelUrl = $null
    do {
        $logs = (Get-Content -LiteralPath $stdout, $stderr -Raw -ErrorAction SilentlyContinue) -join "`n"
        $url = [regex]::Match($logs, '(?i)\|\s*(https://[a-z0-9-]+\.trycloudflare\.com)\s*\|')
        if ($url.Success -and $logs.Contains('Registered tunnel connection')) {
            $tunnelUrl = $url.Groups[1].Value
            break
        }
        if ($tunnelProcess.HasExited) { break }
        Start-Sleep -Milliseconds 250
    } while ($timer.Elapsed.TotalSeconds -lt 90)

    if (!$tunnelUrl -or $tunnelProcess.HasExited) {
        $logs -split '\r?\n' | Where-Object { $_ } | Select-Object -Last 8 | ForEach-Object { Write-Host $_ }
        throw 'Cloudflare did not establish a Quick Tunnel. See the last tunnel messages above.'
    }

    $envFile = Join-Path $PWD.ProviderPath '.env'
    $envStage = "$envFile.$runId.tmp"
    & $node.Source --input-type=module -e $stageEnv $tunnelUrl $envStage
    if ($LASTEXITCODE -ne 0) { throw 'Could not update .env.' }
    [IO.File]::Replace($envStage, $envFile, [NullString]::Value)

    # Keep the new URL effective even if the parent shell has an older value.
    [Environment]::SetEnvironmentVariable('WATCH_PUBLIC_URL', $tunnelUrl, 'Process')
    Write-Host "Viewer URL set in .env: $tunnelUrl"
    Write-Host 'Starting PokeVoiceBot. Keep this window open while playing.'
    & $npm.Source start
    if ($LASTEXITCODE -ne 0) { throw "npm.cmd start exited with code $LASTEXITCODE." }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($tunnelProcess) {
        try {
            if (!$tunnelProcess.HasExited) {
                $tunnelProcess.Kill()
                [void]$tunnelProcess.WaitForExit(5000)
            }
        } catch {
            if (!$tunnelProcess.HasExited) { Write-Warning 'Could not stop the Cloudflare tunnel.' }
        } finally {
            $tunnelProcess.Dispose()
        }
    }
    if ($envStage) { Remove-Item -LiteralPath $envStage -ErrorAction SilentlyContinue }
    if ($logDir) { Remove-Item -LiteralPath $logDir -Recurse -ErrorAction SilentlyContinue }
    [Environment]::SetEnvironmentVariable('WATCH_PUBLIC_URL', $originalUrl, 'Process')
    if ($locked) { $launcherLock.ReleaseMutex() }
    if ($launcherLock) { $launcherLock.Dispose() }
    if ($inProject) { Pop-Location }
}
