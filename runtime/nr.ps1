Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptName = Split-Path -Leaf $PSCommandPath
$ScriptDir = $PSScriptRoot
$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $ScriptDir '..'))
$Containerfile = Join-Path (Join-Path $RepoRoot 'runtime') 'Containerfile'
$ContainerName = if ($env:NR_CONTAINER) { $env:NR_CONTAINER } else { 'node-red-portable' }
$DataDir = if ($env:NR_DATA) {
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:NR_DATA)
} elseif ($ContainerName -eq 'node-red-portable') {
    Join-Path (Join-Path $RepoRoot 'runtime') 'data'
} else {
    Join-Path (Join-Path $RepoRoot 'runtime') "data-$ContainerName"
}
if ($DataDir.Length -gt 1 -and $DataDir -notmatch '^[A-Za-z]:[\\/]$') {
    $DataDir = $DataDir.TrimEnd([char[]]@('\', '/'))
}
$PanelsDir = Join-Path $DataDir 'panels'
$ExportsDir = Join-Path (Join-Path $RepoRoot 'runtime') 'exports'

$ImageName = 'node-red-portable:4.0.9'
$NrPort = if ($env:NR_PORT) { $env:NR_PORT } else { '1880' }

$script:Engine = ''

function Show-Usage {
    @"
Usage: $ScriptName <command> [args]

Manage the local Node-RED portable container ($ImageName).

Commands:
  build                           Build the container image ($ImageName)
  start                           Build if needed, start the container, and wait until ready
  stop                            Stop the running container
  restart                         Stop and start the container
  status                          Show engine, image, container, and HTTP readiness status
  logs [-f]                       Show container logs (use -f to follow)
  deploy FLOW.json                Check JSON array prefix and POST flows to Node-RED (full deploy)
  export [OUT.json]               GET /flows to OUT.json (default: runtime\exports\flows-YYYYmmdd-HHMMSS.json)
  open                            Open the Node-RED editor URL in the default browser
  press TPID PATH [HOLD_MS]       Trigger a panel stand-in press (default holdMs: 100)
  event TPID PATH EVENT [VALUE]   Send a panel stand-in event (Push, Release, or Slide)
  state                           GET and pretty-print /panel-standin/state
  panels SITE_DIR                 Copy SITE_DIR\panels\*.json manifests to NR_DATA\panels and reload
  panel build SITE                Inject sites\SITE\env.json into each *.panel.json, validate, encrypt to .wtp, regenerate manifests
  panel import FILE.wtp SITE      Decrypt a .wtp into SITE's panel source (credentials blanked) and regenerate its manifest
  panel push SITE [--panel NAME] [--yes]  Push SITE's built .wtp to its touch panel through Synergy Designer (Bench controller or --yes)
  reset                           DELETE /panel-standin/state to clear recorded panel feedback
  synctl status|export|deploy|rollback|activate|delete-project|prune SITE [opts]
                                  Real SYN-CTL from sites\SITE\env.json (see tools\synctl.py; deploy: --force, --yes)
  synctl deploy SITE --new-project [NAME]  Keep the old project and deploy in a new one (default SITE-date-time)
  synctl rollback SITE [--yes]    Restore the backup or switch back and delete the new project
  synctl delete-project SITE NAME [--yes]  Delete an inactive project created by synctl
  synctl prune SITE [--dry-run] [--yes]    Preview or delete all inactive projects created by synctl
  synctl activate SITE PROJECT [--yes]     Switch projects and verify the active name
  synctl watch SITE --out FILE [opts]      Toggle DEBUG_RAW on, log /comms debug output, restore on exit (--node, --all, --duration, --yes)
  sim profiles                    List available device simulator profiles
  sim list                        List running device simulators
  sim start PROFILE [NAME] [HOST] Start a device simulator (default host: 127.0.0.11+)
  sim stop NAME|all               Stop a running simulator or all simulators
  sim show NAME                   GET and pretty-print simulator state and log
  sim send NAME LINE...           Send raw line(s) to all connected simulator clients
  sim reset NAME                  Reset simulator state and clear its log
  sim set NAME KEY JSON           Replace one top-level state key with a JSON value
  vendor                          Fetch and verify private assets, then unpack the WyreStorm plugin and this host's touch-ctl-cli into vendor\unpacked\
  help                            Show this help message

Environment variables:
  CONTAINER_ENGINE            Override engine detection (e.g. podman or docker)
  NR_PORT                     Host port mapped to 127.0.0.1:NR_PORT (default: 1880)
  NR_CONTAINER                Override container name (default: node-red-portable)
  NR_DATA                     Override data directory bind-mounted to /data (default: runtime\data, or runtime\data-<NR_CONTAINER> when NR_CONTAINER is set)
  TZ                          Timezone passed through to the container if set
  NODE_RED_CREDENTIAL_SECRET  Credential secret passed through to the container if set
"@
}

function Write-Stderr {
    param([string]$Message)
    [Console]::Error.WriteLine($Message)
}

function Detect-Engine {
    if ($env:CONTAINER_ENGINE) {
        $cmd = Get-Command -Name $env:CONTAINER_ENGINE -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmd) {
            Write-Stderr "Error: CONTAINER_ENGINE='$($env:CONTAINER_ENGINE)' was not found on PATH."
            exit 1
        }
        $script:Engine = $cmd.Source
    } elseif (Get-Command -Name 'podman' -ErrorAction SilentlyContinue) {
        $script:Engine = (Get-Command -Name 'podman' -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    } elseif (Get-Command -Name 'docker' -ErrorAction SilentlyContinue) {
        $script:Engine = (Get-Command -Name 'docker' -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    } else {
        Write-Stderr 'Error: Neither podman nor docker was found on PATH.'
        Write-Stderr 'Install a container engine and try again:'
        Write-Stderr '  - Podman: https://podman.io/docs/installation'
        Write-Stderr '  - Docker: https://docs.docker.com/get-docker/'
        exit 1
    }
}

function Invoke-EngineQuiet {
    param([string[]]$EngineArgs)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $script:Engine @EngineArgs 2>$null
        return [pscustomobject]@{
            ExitCode = $LASTEXITCODE
            Output   = (($out | Out-String).Trim())
        }
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Invoke-Engine {
    param(
        [string[]]$EngineArgs,
        [switch]$SuppressOutput
    )
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($SuppressOutput) {
            & $script:Engine @EngineArgs | Out-Null
        } else {
            & $script:Engine @EngineArgs
        }
        if ($LASTEXITCODE -ne 0) {
            exit $LASTEXITCODE
        }
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Test-Ready {
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:${NrPort}/settings" -Method Get -TimeoutSec 5
        $code = [int]$resp.StatusCode
        return ($code -ge 200 -and $code -lt 300)
    } catch {
        return $false
    }
}

function Write-Urls {
    Write-Output "Node-RED editor: http://127.0.0.1:${NrPort}/"
    Write-Output "Panel stand-in:  http://127.0.0.1:${NrPort}/panel-standin/"
    Write-Output "Setup wizard:    http://127.0.0.1:${NrPort}/setup-wizard/"
}

function Assert-NoArgs {
    param([string[]]$ExtraArgs)
    if ($ExtraArgs -and $ExtraArgs.Count -gt 0) {
        Write-Stderr "Error: Unexpected argument(s): $($ExtraArgs -join ' ')"
        exit 1
    }
}

function Get-ContainerStatus {
    $res = Invoke-EngineQuiet -EngineArgs @('inspect', '-f', '{{.State.Status}}', $ContainerName)
    if ($res.ExitCode -ne 0) {
        return ''
    }
    return $res.Output
}

function Get-BuildHashLabel {
    param(
        [string]$Kind,
        [string]$Name
    )
    $inspectArgs = if ($Kind -eq 'image') {
        @('image', 'inspect', '-f', '{{json .Config.Labels}}', $Name)
    } else {
        @('inspect', '-f', '{{json .Config.Labels}}', $Name)
    }
    $res = Invoke-EngineQuiet -EngineArgs $inspectArgs
    if ($res.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($res.Output) -or $res.Output -eq 'null') {
        return ''
    }
    try {
        $labels = $res.Output | ConvertFrom-Json
        if ($null -eq $labels) {
            return ''
        }
        $prop = $labels.PSObject.Properties['org.wyrestorm.nrp.build-hash']
        if ($null -ne $prop -and $null -ne $prop.Value) {
            return [string]$prop.Value
        }
    } catch {
        return ''
    }
    return ''
}

function Get-BuildHash {
    $fileMap = @{}

    foreach ($relPath in @('runtime/Containerfile', 'runtime/settings.js')) {
        $fullPath = Join-Path $RepoRoot ($relPath.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
        if (Test-Path -LiteralPath $fullPath -PathType Leaf) {
            $fileMap[$relPath] = $fullPath
        }
    }

    $rootPrefix = $RepoRoot.TrimEnd('\', '/')
    $paletteDirs = @(
        (Join-Path (Join-Path $RepoRoot 'palette') 'node-red-panel-standin'),
        (Join-Path (Join-Path $RepoRoot 'palette') 'node-red-device-sim')
    )
    foreach ($dir in $paletteDirs) {
        if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
            continue
        }
        foreach ($file in @(Get-ChildItem -LiteralPath $dir -Recurse -File -Force)) {
            $relPath = $file.FullName.Substring($rootPrefix.Length).TrimStart('\', '/').Replace('\', '/')
            $segments = $relPath.Split([char[]]@('/'))
            if (($segments -ccontains 'node_modules') -or ($segments -ccontains 'test')) {
                continue
            }
            $fileMap[$relPath] = $file.FullName
        }
    }

    $sortedRelPaths = [System.Collections.Generic.List[string]]::new()
    foreach ($key in $fileMap.Keys) {
        $sortedRelPaths.Add([string]$key)
    }
    $sortedRelPaths.Sort([System.StringComparer]::Ordinal)

    $lines = [System.Collections.Generic.List[string]]::new()
    foreach ($relPath in $sortedRelPaths) {
        $hashInfo = Get-FileHash -Algorithm SHA256 -LiteralPath $fileMap[$relPath]
        $fileHash = $hashInfo.Hash.ToLowerInvariant()
        $lines.Add("$fileHash  $relPath")
    }
    $lines.Add('run-flags v2')

    $payload = ($lines -join "`n") + "`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $bytes = $utf8NoBom.GetBytes($payload)

    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha256.ComputeHash($bytes)
    } finally {
        $sha256.Dispose()
    }
    return ([System.BitConverter]::ToString($hashBytes).Replace('-', '').ToLowerInvariant())
}

function Get-HttpErrorDetails {
    param($ErrorRecord)
    $resp = $ErrorRecord.Exception.Response
    if ($null -eq $resp) {
        return $null
    }
    $statusCode = [int]$resp.StatusCode
    $body = ''
    if ($ErrorRecord.ErrorDetails -and $ErrorRecord.ErrorDetails.Message) {
        $body = $ErrorRecord.ErrorDetails.Message
    } elseif ($resp -is [System.Net.HttpWebResponse]) {
        $stream = $resp.GetResponseStream()
        if ($null -ne $stream) {
            $reader = New-Object System.IO.StreamReader($stream)
            try {
                $body = $reader.ReadToEnd()
            } finally {
                $reader.Dispose()
            }
        }
    }
    return [pscustomobject]@{
        StatusCode = $statusCode
        Body       = $body
    }
}

function Write-StandinHttpError {
    param(
        [int]$StatusCode,
        [string]$Body,
        [string]$Path,
        [string]$NotFoundHint
    )
    if ($Body) {
        Write-Stderr $Body
    }
    Write-Stderr "Error: Request to $Path failed with HTTP status $StatusCode."
    if ($StatusCode -eq 404 -and $Path.StartsWith('/device-sim/') -and -not ([string]$Body).Contains('"error"')) {
        Write-Stderr "Error: device-sim plugin not found. The image is older than this workspace: run 'nr.ps1 build' then 'nr.ps1 stop' and 'nr.ps1 start' (recreates the container)."
    } elseif ($StatusCode -eq 404 -and $NotFoundHint) {
        Write-Stderr $NotFoundHint
    }
    if ($StatusCode -eq 500 -and ([string]$Body).Contains('EACCES')) {
        Write-Stderr "Hint: the container predates the port-23 fix; run 'nr.ps1 build', 'nr.ps1 stop', 'nr.ps1 start'."
    }
}

function Invoke-StandinRequest {
    param(
        [string]$Method,
        [string]$Path,
        [hashtable]$BodyObject = $null,
        [string]$NotFoundHint = ''
    )
    $uri = "http://127.0.0.1:${NrPort}${Path}"
    try {
        if ($null -ne $BodyObject) {
            $json = ConvertTo-Json -Compress -InputObject $BodyObject -Depth 5
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            $resp = Invoke-WebRequest -UseBasicParsing `
                -Uri $uri `
                -Method $Method `
                -ContentType 'application/json' `
                -Body $bytes
        } else {
            $resp = Invoke-WebRequest -UseBasicParsing `
                -Uri $uri `
                -Method $Method
        }
        $statusCode = [int]$resp.StatusCode
        if ($statusCode -lt 200 -or $statusCode -ge 300) {
            Write-StandinHttpError -StatusCode $statusCode -Body ([string]$resp.Content) -Path $Path -NotFoundHint $NotFoundHint
            exit 1
        }
        return [string]$resp.Content
    } catch {
        $errInfo = Get-HttpErrorDetails -ErrorRecord $_
        if ($null -ne $errInfo) {
            Write-StandinHttpError -StatusCode $errInfo.StatusCode -Body ([string]$errInfo.Body) -Path $Path -NotFoundHint $NotFoundHint
        } else {
            Write-Stderr "Error: Request to $Path failed: $($_.Exception.Message)"
        }
        exit 1
    }
}

function Invoke-Build {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    Detect-Engine
    $buildHash = Get-BuildHash
    Write-Output "Building $ImageName using $script:Engine..."
    Invoke-Engine -EngineArgs @('build', '--label', "org.wyrestorm.nrp.build-hash=$buildHash", '-t', $ImageName, '-f', $Containerfile, $RepoRoot)
}

function Invoke-Start {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    Detect-Engine

    $buildHash = Get-BuildHash
    $imageHash = Get-BuildHashLabel -Kind 'image' -Name $ImageName
    if ($imageHash -ne $buildHash) {
        Write-Output 'Image is out of date; rebuilding...'
        Invoke-Build -ExtraArgs @()
    }

    New-Item -ItemType Directory -Force -Path $PanelsDir | Out-Null

    $status = Get-ContainerStatus
    if ($status) {
        $containerHash = Get-BuildHashLabel -Kind 'container' -Name $ContainerName
        if ($containerHash -ne $buildHash) {
            Write-Output "Container is out of date; recreating (flows and settings in $DataDir are kept)..."
            if ($status -eq 'running') {
                Invoke-Engine -EngineArgs @('stop', $ContainerName) -SuppressOutput
            }
            Invoke-Engine -EngineArgs @('rm', '-f', $ContainerName) -SuppressOutput
        } elseif ($status -eq 'running') {
            Write-Output "Container '$ContainerName' is already running."
            Write-Urls
            return
        } else {
            Invoke-Engine -EngineArgs @('rm', '-f', $ContainerName) -SuppressOutput
        }
    }

    $runArgs = [System.Collections.Generic.List[string]]::new()
    $runArgs.AddRange([string[]]@(
        'run',
        '-d',
        '--name', $ContainerName,
        '--restart', 'unless-stopped',
        '--label', "org.wyrestorm.nrp.build-hash=$buildHash",
        '-p', "127.0.0.1:${NrPort}:1880",
        '--sysctl', 'net.ipv4.ip_unprivileged_port_start=0',
        '-v', "${DataDir}:/data"
    ))

    if ($env:TZ) {
        $runArgs.AddRange([string[]]@('-e', "TZ=$($env:TZ)"))
    }

    if ($env:NODE_RED_CREDENTIAL_SECRET) {
        $runArgs.AddRange([string[]]@('-e', "NODE_RED_CREDENTIAL_SECRET=$($env:NODE_RED_CREDENTIAL_SECRET)"))
    }

    $runArgs.Add($ImageName)
    Invoke-Engine -EngineArgs $runArgs.ToArray() -SuppressOutput

    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Ready) {
            $ready = $true
            break
        }
        Start-Sleep -Seconds 1
    }

    if (-not $ready) {
        Write-Stderr "Error: Node-RED did not become ready within 60 seconds on http://127.0.0.1:${NrPort}."
        Write-Stderr "Check logs with: $ScriptName logs"
        exit 1
    }

    Write-Urls
}

function Invoke-Stop {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    Detect-Engine

    $status = Get-ContainerStatus
    if (-not $status) {
        Write-Output "Container '$ContainerName' does not exist."
        return
    }

    if ($status -eq 'running') {
        Invoke-Engine -EngineArgs @('stop', $ContainerName) -SuppressOutput
        Write-Output "Stopped '$ContainerName'."
    } else {
        Write-Output "Container '$ContainerName' is not running (status: $status)."
    }
}

function Invoke-Restart {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    Invoke-Stop -ExtraArgs @()
    Invoke-Start -ExtraArgs @()
}

function Invoke-Status {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    Detect-Engine

    $buildHash = Get-BuildHash
    $imgCheck = Invoke-EngineQuiet -EngineArgs @('image', 'inspect', $ImageName)
    if ($imgCheck.ExitCode -eq 0) {
        $imageHash = Get-BuildHashLabel -Kind 'image' -Name $ImageName
        $imageState = if ($imageHash -eq $buildHash) { 'present' } else { 'present (out of date)' }
    } else {
        $imageState = 'missing'
    }

    $containerStatus = Get-ContainerStatus
    if ($containerStatus) {
        $containerHash = Get-BuildHashLabel -Kind 'container' -Name $ContainerName
        $containerState = $containerStatus
        $containerSuffix = if ($containerHash -ne $buildHash) { ' (out of date)' } else { '' }
    } else {
        $containerState = 'not created'
        $containerSuffix = ''
    }

    Write-Output "Engine:    $script:Engine"
    Write-Output "Image:     $ImageName ($imageState)"
    Write-Output "Container: $ContainerName ($containerState)$containerSuffix"
    Write-Output "Data dir:  $DataDir"

    if ($containerStatus -eq 'running') {
        if (Test-Ready) {
            Write-Output "HTTP:      ready (http://127.0.0.1:${NrPort}/)"
        } else {
            Write-Output "HTTP:      not ready (http://127.0.0.1:${NrPort}/)"
        }
    }
}

function Invoke-Logs {
    param([string[]]$ExtraArgs)
    Detect-Engine

    $follow = $false
    if ($ExtraArgs -and $ExtraArgs.Count -eq 1 -and $ExtraArgs[0] -eq '-f') {
        $follow = $true
    } elseif ($ExtraArgs -and $ExtraArgs.Count -ne 0) {
        Write-Stderr "Error: Usage: $ScriptName logs [-f]"
        exit 1
    }

    $inspect = Invoke-EngineQuiet -EngineArgs @('inspect', $ContainerName)
    if ($inspect.ExitCode -ne 0) {
        Write-Stderr "Error: Container '$ContainerName' does not exist."
        exit 1
    }

    if ($follow) {
        Invoke-Engine -EngineArgs @('logs', '-f', $ContainerName)
    } else {
        Invoke-Engine -EngineArgs @('logs', $ContainerName)
    }
}

function Assert-JsonArrayPrefix {
    param(
        [string]$FlowFile,
        [string]$JsonText
    )
    $trimmed = $JsonText.TrimStart([char]0xFEFF).Trim()
    if (-not $trimmed.StartsWith('[')) {
        Write-Stderr "Error: '$FlowFile' must be a JSON array."
        exit 1
    }
}

function Invoke-Deploy {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -ne 1) {
        Write-Stderr "Error: Usage: $ScriptName deploy FLOW.json"
        exit 1
    }

    $flowFile = $ExtraArgs[0]
    if (-not (Test-Path -LiteralPath $flowFile -PathType Leaf)) {
        Write-Stderr "Error: Flow file not found: $flowFile"
        exit 1
    }

    $resolvedFlowFile = (Resolve-Path -LiteralPath $flowFile).Path
    $bytes = [System.IO.File]::ReadAllBytes($resolvedFlowFile)
    $jsonText = [System.Text.Encoding]::UTF8.GetString($bytes)
    Assert-JsonArrayPrefix -FlowFile $flowFile -JsonText $jsonText

    $headers = @{
        'Node-RED-Deployment-Type' = 'full'
    }

    try {
        $resp = Invoke-WebRequest -UseBasicParsing `
            -Uri "http://127.0.0.1:${NrPort}/flows" `
            -Method Post `
            -ContentType 'application/json' `
            -Headers $headers `
            -Body $bytes
        $statusCode = [int]$resp.StatusCode
        Write-Output "HTTP status: $statusCode"
        if ($statusCode -lt 200 -or $statusCode -ge 300) {
            if ($resp.Content) {
                Write-Stderr $resp.Content
            }
            Write-Stderr "Error: Deploy failed with HTTP status $statusCode."
            exit 1
        }
    } catch {
        $errInfo = Get-HttpErrorDetails -ErrorRecord $_
        if ($null -ne $errInfo) {
            Write-Output "HTTP status: $($errInfo.StatusCode)"
            if ($errInfo.Body) {
                Write-Stderr $errInfo.Body
            }
            Write-Stderr "Error: Deploy failed with HTTP status $($errInfo.StatusCode)."
        } else {
            Write-Stderr "Error: Deploy failed: $($_.Exception.Message)"
        }
        exit 1
    }
}

function Invoke-Export {
    param([string[]]$ExtraArgs)
    if ($ExtraArgs -and $ExtraArgs.Count -gt 1) {
        Write-Stderr "Error: Usage: $ScriptName export [OUT.json]"
        exit 1
    }

    $outFile = if ($ExtraArgs -and $ExtraArgs.Count -eq 1) {
        $ExtraArgs[0]
    } else {
        Join-Path $ExportsDir ("flows-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    }

    $outFullPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($outFile)

    $headers = @{
        'Node-RED-API-Version' = 'v1'
    }

    try {
        $resp = Invoke-WebRequest -UseBasicParsing `
            -Uri "http://127.0.0.1:${NrPort}/flows" `
            -Method Get `
            -Headers $headers
        $statusCode = [int]$resp.StatusCode
        Write-Output "HTTP status: $statusCode"
        if ($statusCode -lt 200 -or $statusCode -ge 300) {
            if ($resp.Content) {
                Write-Stderr $resp.Content
            }
            Write-Stderr "Error: Export failed with HTTP status $statusCode."
            exit 1
        }

        $outParent = Split-Path -Parent $outFullPath
        if ($outParent) {
            New-Item -ItemType Directory -Force -Path $outParent | Out-Null
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($outFullPath, [string]$resp.Content, $utf8NoBom)
        Write-Output "Exported flows to $outFile"
    } catch {
        $errInfo = Get-HttpErrorDetails -ErrorRecord $_
        if ($null -ne $errInfo) {
            Write-Output "HTTP status: $($errInfo.StatusCode)"
            if ($errInfo.Body) {
                Write-Stderr $errInfo.Body
            }
            Write-Stderr "Error: Export failed with HTTP status $($errInfo.StatusCode)."
        } else {
            Write-Stderr "Error: Export failed: $($_.Exception.Message)"
        }
        exit 1
    }
}

function Invoke-Open {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    $url = "http://127.0.0.1:${NrPort}/"
    Start-Process $url
}

function Invoke-Press {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -lt 2 -or $ExtraArgs.Count -gt 3) {
        Write-Stderr "Error: Usage: $ScriptName press TPID PATH [HOLD_MS]"
        exit 1
    }

    $tpId = $ExtraArgs[0]
    $path = $ExtraArgs[1]
    [int]$holdMs = 100
    if ($ExtraArgs.Count -eq 3) {
        if (-not [int]::TryParse($ExtraArgs[2], [ref]$holdMs) -or $holdMs -lt 0) {
            Write-Stderr 'Error: HOLD_MS must be a non-negative integer.'
            exit 1
        }
    }

    $payload = @{
        tpId   = $tpId
        path   = $path
        holdMs = $holdMs
    }

    $content = Invoke-StandinRequest `
        -Method 'Post' `
        -Path '/panel-standin/press' `
        -BodyObject $payload `
        -NotFoundHint "No deployed 'ui command' with tpId='$tpId' and path='$path'."
    if ($content) {
        Write-Output $content
    }
}

function Invoke-Event {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -lt 3 -or $ExtraArgs.Count -gt 4) {
        Write-Stderr "Error: Usage: $ScriptName event TPID PATH EVENT [VALUE]"
        exit 1
    }

    $tpId = $ExtraArgs[0]
    $path = $ExtraArgs[1]
    $event = $ExtraArgs[2]
    if ($event -cnotin @('Push', 'Release', 'Slide')) {
        Write-Stderr 'Error: EVENT must be Push, Release, or Slide.'
        exit 1
    }

    $payload = @{
        tpId  = $tpId
        path  = $path
        event = $event
    }
    if ($ExtraArgs.Count -eq 4) {
        $payload['value'] = $ExtraArgs[3]
    }

    $content = Invoke-StandinRequest `
        -Method 'Post' `
        -Path '/panel-standin/event' `
        -BodyObject $payload
    if ($content) {
        Write-Output $content
    }
}

function Invoke-State {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    $content = Invoke-StandinRequest -Method 'Get' -Path '/panel-standin/state'
    if (-not [string]::IsNullOrWhiteSpace($content)) {
        try {
            $pretty = $content | ConvertFrom-Json | ConvertTo-Json -Depth 20
            Write-Output $pretty
        } catch {
            Write-Output $content
        }
    }
}

function Invoke-Panels {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -ne 1) {
        Write-Stderr "Error: Usage: $ScriptName panels SITE_DIR"
        exit 1
    }

    $siteDir = $ExtraArgs[0]
    $resolvedSiteDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($siteDir)
    if (-not (Test-Path -LiteralPath $resolvedSiteDir -PathType Container)) {
        Write-Stderr "Error: Site directory not found: $siteDir"
        exit 1
    }

    $sitePanelsDir = Join-Path $resolvedSiteDir 'panels'
    if (-not (Test-Path -LiteralPath $sitePanelsDir -PathType Container)) {
        Write-Stderr "Error: Panels directory not found: $sitePanelsDir"
        exit 1
    }

    New-Item -ItemType Directory -Force -Path $PanelsDir | Out-Null
    $jsonFiles = @(Get-ChildItem -LiteralPath $sitePanelsDir -Filter '*.json' -File | Where-Object { $_.Name -notlike '*.panel.json' })
    foreach ($file in $jsonFiles) {
        Copy-Item -LiteralPath $file.FullName -Destination $PanelsDir -Force
    }
    Write-Output "Copied $($jsonFiles.Count) panel manifest(s) to $PanelsDir."

    $content = Invoke-StandinRequest -Method 'Get' -Path '/panel-standin/reload'
    if (-not [string]::IsNullOrWhiteSpace($content)) {
        try {
            $reloadObj = $content | ConvertFrom-Json
            if ($null -ne $reloadObj.PSObject.Properties['loaded']) {
                Write-Output "Loaded $($reloadObj.loaded) panel manifest(s)."
            } elseif ($null -ne $reloadObj.PSObject.Properties['count']) {
                Write-Output "Loaded $($reloadObj.count) panel manifest(s)."
            } else {
                Write-Output $content
            }
        } catch {
            Write-Output $content
        }
    }
}

function Invoke-Panel {
    param([string[]]$ExtraArgs)
    $usage = "Error: Usage: $ScriptName panel build SITE | panel import FILE.wtp SITE | panel push SITE [--panel NAME] [--yes]"
    $sub = if ($ExtraArgs -and $ExtraArgs.Count -gt 0) { $ExtraArgs[0] } else { '' }
    $rest = @(if ($ExtraArgs -and $ExtraArgs.Count -gt 1) { $ExtraArgs[1..($ExtraArgs.Count - 1)] })
    $expected = switch ($sub) { 'build' { 1 } 'import' { 2 } 'push' { 1 } default { -1 } }
    $badCount = if ($sub -eq 'push') { $rest.Count -lt 1 } else { $rest.Count -ne $expected }
    if ($expected -lt 0 -or $badCount) {
        Write-Stderr $usage
        exit 1
    }

    $python = @('py', 'python3', 'python') | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue } | Select-Object -First 1
    if (-not $python) {
        Write-Stderr "Error: Python 3 is required for 'panel'."
        exit 1
    }
    $pythonArgs = if ($python -eq 'py') { @('-3') } else { @() }
    $tool = Join-Path (Join-Path $RepoRoot 'tools') 'panel_source.py'
    & $python @pythonArgs $tool $sub @rest
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# Deploy and inspect Site flows on a real SYN-CTL (tools/synctl.py, ADR 0016).
# tests/check.sh is Bash-only, so on Windows deploy relies on the validation inside synctl.py.
function Invoke-Synctl {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -eq 0) {
        Write-Stderr "Error: Usage: $ScriptName synctl status|export|deploy|rollback|activate|delete-project|prune|watch SITE [options]"
        exit 1
    }
    $python = @('py', 'python3', 'python') | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue } | Select-Object -First 1
    if (-not $python) {
        Write-Stderr "Error: Python 3 is required for 'synctl'."
        exit 1
    }
    $pythonArgs = if ($python -eq 'py') { @('-3') } else { @() }
    $tool = Join-Path (Join-Path $RepoRoot 'tools') 'synctl.py'
    $toolArgs = @($ExtraArgs | Where-Object { $_ -ne '--skip-check' })
    & $python @pythonArgs $tool @toolArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

function Invoke-Vendor {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs

    $vendorDir = Join-Path $RepoRoot 'vendor'
    $unpackDir = Join-Path $vendorDir 'unpacked'
    $repo = 'WSTechSales/node-red-portable-vendor'
    $assets = Import-Csv -LiteralPath (Join-Path $vendorDir 'assets.tsv') -Delimiter "`t" -Header Asset,Digest,Destination
    foreach ($row in $assets) {
        $file = Join-Path $RepoRoot $row.Destination
        if (!(Test-Path -LiteralPath $file -PathType Leaf) -or
            (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $row.Digest) {
            if (!(Get-Command gh -ErrorAction SilentlyContinue)) {
                throw "Install GitHub CLI (gh) and run 'gh auth login' to download from $repo."
            }
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
            $tmp = Join-Path $vendorDir ('tmp.' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $tmp | Out-Null
            try {
                Write-Output "Downloading $($row.Asset)"
                & gh release download v1 --repo $repo --pattern $row.Asset --dir $tmp
                if ($LASTEXITCODE -ne 0) { throw "Run 'gh auth login' and check read access to $repo." }
                $download = Join-Path $tmp $row.Asset
                if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $row.Digest) {
                    throw "SHA-256 mismatch for $($row.Asset)."
                }
                Move-Item -LiteralPath $download -Destination $file -Force
            } finally {
                Remove-Item -LiteralPath $tmp -Recurse -Force
            }
        }
        switch -Wildcard ($row.Asset) {
            'wyrestorm-syn-ctl-*.zip' { $pluginZip = Get-Item -LiteralPath $file }
            'touch-ctl-cli-*-all-platforms.zip' { $cliZip = Get-Item -LiteralPath $file }
        }
    }

    if ([System.Environment]::OSVersion.Platform -eq 'Win32NT') {
        $platform = 'win32-x64'
        $archiveExt = '.zip'
        $binName = 'touch-ctl-cli.exe'
    } else {
        $os = if ((& uname -s) -eq 'Darwin') { 'darwin' } else { 'linux' }
        $arch = if ((& uname -m) -match 'arm64|aarch64') { 'arm64' } else { 'x64' }
        $platform = "$os-$arch"
        $archiveExt = '.tar.gz'
        $binName = 'touch-ctl-cli'
    }

    $pluginDir = Join-Path $unpackDir 'wyrestorm-syn-ctl'
    $cliDir = Join-Path $unpackDir 'touch-ctl-cli'
    $cliBin = Join-Path $cliDir $binName
    $stampFile = Join-Path $unpackDir '.unpacked'
    $stamp = "$($pluginZip.Name) $($cliZip.Name) $platform"
    $unpacked = (Test-Path -LiteralPath (Join-Path $pluginDir 'scripts\plugin-root.sh')) -and
        (Test-Path -LiteralPath $cliBin) -and
        (Test-Path -LiteralPath $stampFile) -and
        ((Get-Content -LiteralPath $stampFile -Raw).Trim() -eq $stamp)

    if ($unpacked) {
        Write-Output 'Vendor tools already unpacked.'
    } else {
        New-Item -ItemType Directory -Force -Path $unpackDir | Out-Null
        $tmp = Join-Path $unpackDir ('tmp.' + [guid]::NewGuid().ToString('N').Substring(0, 6))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            Expand-Archive -LiteralPath $pluginZip.FullName -DestinationPath (Join-Path $tmp 'plugin') -Force
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $zip = [System.IO.Compression.ZipFile]::OpenRead($cliZip.FullName)
            try {
                $entries = @($zip.Entries | Where-Object { $_.FullName.EndsWith("-$platform$archiveExt") })
                if ($entries.Count -ne 1) { throw "no touch-ctl-cli build for $platform in $($cliZip.Name)" }
                $archive = Join-Path $tmp $entries[0].Name
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $archive, $true)
            } finally {
                $zip.Dispose()
            }
            $cliTmp = Join-Path $tmp 'cli'
            New-Item -ItemType Directory -Path $cliTmp | Out-Null
            if ($archiveExt -eq '.zip') {
                Expand-Archive -LiteralPath $archive -DestinationPath $cliTmp -Force
            } else {
                & tar -xzf $archive -C $cliTmp --strip-components=1
                if ($LASTEXITCODE -ne 0) { throw 'tar failed to unpack touch-ctl-cli' }
                & chmod +x (Join-Path $cliTmp $binName)
            }
            Remove-Item -LiteralPath $pluginDir, $cliDir -Recurse -Force -ErrorAction SilentlyContinue
            Move-Item -LiteralPath (Join-Path $tmp 'plugin\wyrestorm-syn-ctl') -Destination $pluginDir
            Move-Item -LiteralPath $cliTmp -Destination $cliDir
            Set-Content -LiteralPath $stampFile -Value $stamp
        } finally {
            Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
        }
        Write-Output "Unpacked $($pluginZip.Name) and touch-ctl-cli ($platform) into $unpackDir."
    }

    Write-Output "Plugin:        $pluginDir"
    Write-Output "touch-ctl-cli: $cliBin"
    Write-Output "Set before reading the plugin skills: `$env:WYRESTORM_PLUGIN_ROOT = '$pluginDir'"
}

function Invoke-Reset {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    $content = Invoke-StandinRequest -Method 'Delete' -Path '/panel-standin/state'
    if ($content) {
        Write-Output $content
    } else {
        Write-Output 'Reset panel stand-in state.'
    }
}

function Write-PrettyJson {
    param([string]$Content)
    if ([string]::IsNullOrWhiteSpace($Content)) {
        return
    }
    if ($Content.TrimStart().StartsWith('[')) {
        Write-Output $Content
        return
    }
    try {
        $pretty = $Content | ConvertFrom-Json | ConvertTo-Json -Depth 20
        Write-Output $pretty
    } catch {
        Write-Output $Content
    }
}

function Invoke-SimProfiles {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    $content = Invoke-StandinRequest -Method 'Get' -Path '/device-sim/profiles'
    Write-PrettyJson -Content $content
}

function Invoke-SimList {
    param([string[]]$ExtraArgs)
    Assert-NoArgs -ExtraArgs $ExtraArgs
    $content = Invoke-StandinRequest -Method 'Get' -Path '/device-sim/sims'
    Write-PrettyJson -Content $content
}

function Invoke-SimStart {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -lt 1 -or $ExtraArgs.Count -gt 3) {
        Write-Stderr "Error: Usage: $ScriptName sim start PROFILE [NAME] [HOST]"
        exit 1
    }

    $payload = @{
        profile = $ExtraArgs[0]
    }
    if ($ExtraArgs.Count -ge 2 -and -not [string]::IsNullOrEmpty($ExtraArgs[1])) {
        $payload['name'] = $ExtraArgs[1]
    }
    if ($ExtraArgs.Count -ge 3 -and -not [string]::IsNullOrEmpty($ExtraArgs[2])) {
        $payload['host'] = $ExtraArgs[2]
    }

    $content = Invoke-StandinRequest -Method 'Post' -Path '/device-sim/sims' -BodyObject $payload
    if (-not [string]::IsNullOrWhiteSpace($content)) {
        try {
            $sim = $content | ConvertFrom-Json
            if ($null -ne $sim.PSObject.Properties['name'] -and
                $null -ne $sim.PSObject.Properties['host'] -and
                $null -ne $sim.PSObject.Properties['port']) {
                Write-Output "$($sim.name) listening on $($sim.host):$($sim.port) - set the device tab's <PREFIX>_IP to $($sim.host)"
            } else {
                Write-Output $content
            }
        } catch {
            Write-Output $content
        }
    }
}

function Invoke-SimStop {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -ne 1) {
        Write-Stderr "Error: Usage: $ScriptName sim stop NAME|all"
        exit 1
    }

    $target = $ExtraArgs[0]
    $escaped = [Uri]::EscapeDataString($target)
    $content = Invoke-StandinRequest -Method 'Delete' -Path "/device-sim/sims/$escaped"
    if ($content) {
        Write-Output $content
    } elseif ($target -eq 'all') {
        Write-Output 'Stopped all simulators.'
    } else {
        Write-Output "Stopped simulator '$target'."
    }
}

function Invoke-SimShow {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -ne 1) {
        Write-Stderr "Error: Usage: $ScriptName sim show NAME"
        exit 1
    }

    $name = $ExtraArgs[0]
    $escaped = [Uri]::EscapeDataString($name)
    $content = Invoke-StandinRequest -Method 'Get' -Path "/device-sim/sims/$escaped"
    Write-PrettyJson -Content $content
}

function Invoke-SimSend {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -lt 2) {
        Write-Stderr "Error: Usage: $ScriptName sim send NAME LINE..."
        exit 1
    }

    $name = $ExtraArgs[0]
    $lines = @($ExtraArgs | Select-Object -Skip 1)
    $payload = @{
        lines = @($lines)
    }

    $escaped = [Uri]::EscapeDataString($name)
    $content = Invoke-StandinRequest -Method 'Post' -Path "/device-sim/sims/${escaped}/send" -BodyObject $payload
    if ($content) {
        Write-Output $content
    }
}

function Invoke-SimReset {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -ne 1) {
        Write-Stderr "Error: Usage: $ScriptName sim reset NAME"
        exit 1
    }

    $name = $ExtraArgs[0]
    $escaped = [Uri]::EscapeDataString($name)
    $content = Invoke-StandinRequest -Method 'Post' -Path "/device-sim/sims/${escaped}/reset"
    if ($content) {
        Write-Output $content
    } else {
        Write-Output "Reset simulator '$name'."
    }
}

function Invoke-SimSet {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -ne 3) {
        Write-Stderr "Error: Usage: $ScriptName sim set NAME KEY JSON"
        exit 1
    }

    $name = $ExtraArgs[0]
    try {
        $value = $ExtraArgs[2] | ConvertFrom-Json -ErrorAction Stop
    } catch {
        Write-Stderr "Error: JSON is not valid: $($_.Exception.Message)"
        exit 1
    }
    $payload = @{
        key   = $ExtraArgs[1]
        value = $value
    }

    $escaped = [Uri]::EscapeDataString($name)
    $content = Invoke-StandinRequest -Method 'Post' -Path "/device-sim/sims/${escaped}/state" -BodyObject $payload
    if ($content) {
        Write-Output $content
    } else {
        Write-Output "Set '$($ExtraArgs[1])' on simulator '$name'."
    }
}

function Invoke-Sim {
    param([string[]]$ExtraArgs)
    if (-not $ExtraArgs -or $ExtraArgs.Count -eq 0) {
        Write-Stderr "Error: Missing 'sim' subcommand."
        Show-Usage | ForEach-Object { Write-Stderr $_ }
        exit 1
    }

    $simSub = $ExtraArgs[0]
    $rest = if ($ExtraArgs.Count -gt 1) {
        [string[]]$ExtraArgs[1..($ExtraArgs.Count - 1)]
    } else {
        @()
    }

    switch -Exact ($simSub) {
        'profiles' { Invoke-SimProfiles -ExtraArgs $rest }
        'list'     { Invoke-SimList -ExtraArgs $rest }
        'start'    { Invoke-SimStart -ExtraArgs $rest }
        'stop'     { Invoke-SimStop -ExtraArgs $rest }
        'show'     { Invoke-SimShow -ExtraArgs $rest }
        'send'     { Invoke-SimSend -ExtraArgs $rest }
        'reset'    { Invoke-SimReset -ExtraArgs $rest }
        'set'      { Invoke-SimSet -ExtraArgs $rest }
        default {
            Write-Stderr "Error: Unknown 'sim' subcommand '$simSub'."
            Show-Usage | ForEach-Object { Write-Stderr $_ }
            exit 1
        }
    }
}

function Main {
    param([string[]]$CliArgs)
    if (-not $CliArgs -or $CliArgs.Count -eq 0) {
        Show-Usage | ForEach-Object { Write-Stderr $_ }
        exit 1
    }

    $subcommand = $CliArgs[0]
    $rest = if ($CliArgs.Count -gt 1) {
        [string[]]$CliArgs[1..($CliArgs.Count - 1)]
    } else {
        @()
    }

    switch -Exact ($subcommand) {
        'build'   { Invoke-Build -ExtraArgs $rest }
        'start'   { Invoke-Start -ExtraArgs $rest }
        'stop'    { Invoke-Stop -ExtraArgs $rest }
        'restart' { Invoke-Restart -ExtraArgs $rest }
        'status'  { Invoke-Status -ExtraArgs $rest }
        'logs'    { Invoke-Logs -ExtraArgs $rest }
        'deploy'  { Invoke-Deploy -ExtraArgs $rest }
        'export'  { Invoke-Export -ExtraArgs $rest }
        'open'    { Invoke-Open -ExtraArgs $rest }
        'press'   { Invoke-Press -ExtraArgs $rest }
        'event'   { Invoke-Event -ExtraArgs $rest }
        'state'   { Invoke-State -ExtraArgs $rest }
        'panels'  { Invoke-Panels -ExtraArgs $rest }
        'reset'   { Invoke-Reset -ExtraArgs $rest }
        'sim'     { Invoke-Sim -ExtraArgs $rest }
        'vendor'  { Invoke-Vendor -ExtraArgs $rest }
        'panel'   { Invoke-Panel -ExtraArgs $rest }
        'synctl'  { Invoke-Synctl -ExtraArgs $rest }
        'help'    { Show-Usage }
        '-h'      { Show-Usage }
        '--help'  { Show-Usage }
        default {
            Write-Stderr "Error: Unknown subcommand '$subcommand'."
            Show-Usage | ForEach-Object { Write-Stderr $_ }
            exit 1
        }
    }
}

Main -CliArgs $args
