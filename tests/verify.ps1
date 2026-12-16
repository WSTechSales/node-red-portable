param(
    [switch]$Force,
    [switch]$Keep,
    [Alias('h')]
    [switch]$Help,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$RemainingArgs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptName = Split-Path -Leaf $PSCommandPath
$ScriptDir = $PSScriptRoot
$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $ScriptDir '..'))
$NrScript = Join-Path (Join-Path $RepoRoot 'runtime') 'nr.ps1'
$Fixture = Join-Path (Join-Path (Join-Path $RepoRoot 'tests') 'fixtures') 'verify-flow.json'
$EvidenceRoot = Join-Path (Join-Path $RepoRoot 'tests') 'evidence'
$ContainerName = 'node-red-portable-verify'
$NrPort = if ($env:NR_PORT) { $env:NR_PORT } else { '18890' }

$script:SavedEnv = @{
    NR_CONTAINER = if (Test-Path 'Env:NR_CONTAINER') { $env:NR_CONTAINER } else { $null }
    NR_PORT      = if (Test-Path 'Env:NR_PORT') { $env:NR_PORT } else { $null }
    NR_DATA      = if (Test-Path 'Env:NR_DATA') { $env:NR_DATA } else { $null }
}

$script:Engine = ''

function Show-Usage {
    @"
Usage: $ScriptName [-Force] [-Keep] [-Help]

Rerunnable end-to-end verification for node-red-portable:
  Launch -> Doctor (before) -> Drive -> Evidence -> Doctor (after) + Cleanup

Uses an isolated container ('$ContainerName') and a fresh temporary
data directory so your runtime container and runtime/data/ are never touched.

Options:
  -Force     Stop and remove an existing '$ContainerName' container before starting
  -Keep      Skip Cleanup so '$ContainerName' and simulators stay running on NR_PORT
  -Help, -h  Show this help message

Environment:
  NR_PORT           Host port for Node-RED (1024-65535, default: 18890)
  CONTAINER_ENGINE  Passed through to runtime/nr.ps1 (podman or docker)
"@
}

if ($RemainingArgs) {
    foreach ($arg in $RemainingArgs) {
        switch -Exact ($arg) {
            '--force' { $Force = $true }
            '--keep'  { $Keep = $true }
            '--help'  { $Help = $true }
            default {
                [Console]::Error.WriteLine("Error: Unknown option '$arg'.")
                Show-Usage | ForEach-Object { [Console]::Error.WriteLine($_) }
                exit 1
            }
        }
    }
}

if ($Help) {
    Show-Usage
    exit 0
}

# HOLD: PS 5.1 lacks $IsWindows and throws under StrictMode if read directly.
$script:OnWindows = ($PSVersionTable.PSVersion.Major -lt 6) -or [bool](Get-Variable -Name IsWindows -ValueOnly -ErrorAction SilentlyContinue)
if ($PSVersionTable.PSVersion.Major -ge 6) {
    $script:PsExe = Join-Path $PSHOME 'pwsh'
    if (-not (Test-Path -LiteralPath $script:PsExe)) {
        $script:PsExe = Join-Path $PSHOME 'pwsh.exe'
    }
    if (-not (Test-Path -LiteralPath $script:PsExe)) {
        $script:PsExe = 'pwsh'
    }
} else {
    $script:PsExe = Join-Path $PSHOME 'powershell.exe'
}

$WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("nr-verify-work-" + [Guid]::NewGuid().ToString('N'))
$NrData = Join-Path ([System.IO.Path]::GetTempPath()) ("nr-verify-data-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
New-Item -ItemType Directory -Force -Path $NrData | Out-Null

$script:EvidenceDir = ''
$script:EvidenceArchive = ''
$script:StartedRuntime = $false
$script:CleanupDone = $false
$script:OverallOk = $false
$script:StepFailed = $false
$script:CurrentStep = 'Startup'
$script:NhdHost = ''
$script:NhdPort = ''
$script:ApoHost = ''
$script:ApoPort = ''

function Format-SingleLine {
    param([string]$Text)
    if ($null -eq $Text) {
        return ''
    }
    $single = ($Text -replace "[\r\n]+", ' ') -replace ' {2,}', ' '
    return $single.Trim()
}

function Pass-Step {
    param(
        [string]$Step,
        [string]$Message
    )
    Write-Output ("PASS {0}: {1}" -f $Step, (Format-SingleLine $Message))
}

function Fail-Step {
    param(
        [string]$Step,
        [string]$Reason
    )
    $script:StepFailed = $true
    Write-Output ("FAIL {0}: {1}" -f $Step, (Format-SingleLine $Reason))
    throw [System.Exception]::new('verify step failed')
}

function Detect-Engine {
    if ($env:CONTAINER_ENGINE) {
        $cmd = Get-Command -Name $env:CONTAINER_ENGINE -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmd) {
            return $false
        }
        $script:Engine = $cmd.Source
        return $true
    }
    $podmanCmd = Get-Command -Name 'podman' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($podmanCmd) {
        $script:Engine = $podmanCmd.Source
        return $true
    }
    $dockerCmd = Get-Command -Name 'docker' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($dockerCmd) {
        $script:Engine = $dockerCmd.Source
        return $true
    }
    return $false
}

function Invoke-ProcessCapture {
    param(
        [string]$Executable,
        [string[]]$Arguments
    )
    # HOLD: PS 5.1 turns native stderr into terminating ErrorRecords under Action=Stop.
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $Executable @Arguments 2>&1
        $code = $LASTEXITCODE
        $text = (($out | ForEach-Object { $_.ToString() }) -join "`n").Trim()
        return [pscustomobject]@{
            ExitCode = $code
            Output   = $text
        }
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Invoke-Nr {
    param([string[]]$NrArgs)
    $psArgs = [System.Collections.Generic.List[string]]::new()
    $psArgs.Add('-NoProfile')
    if ($script:OnWindows) {
        $psArgs.AddRange([string[]]@('-ExecutionPolicy', 'Bypass'))
    }
    $psArgs.AddRange([string[]]@('-File', $NrScript))
    if ($NrArgs) {
        $psArgs.AddRange($NrArgs)
    }
    return (Invoke-ProcessCapture -Executable $script:PsExe -Arguments $psArgs.ToArray())
}

function Invoke-EngineCapture {
    param([string[]]$EngineArgs)
    return (Invoke-ProcessCapture -Executable $script:Engine -Arguments $EngineArgs)
}

function Get-HttpErrorText {
    param($ErrorRecord)
    $respProp = $ErrorRecord.Exception.PSObject.Properties['Response']
    $resp = if ($respProp) { $respProp.Value } else { $null }
    if ($null -eq $resp) {
        return $ErrorRecord.Exception.Message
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
    return ("HTTP {0}: {1}" -f $statusCode, $body)
}

function Test-JsonFromFile {
    param(
        [string]$FilePath,
        [scriptblock]$Predicate
    )
    $raw = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    $obj = $raw | ConvertFrom-Json
    return (& $Predicate $obj)
}

function Test-SimState {
    param(
        [string]$SimName,
        [scriptblock]$Predicate,
        [string]$OutFile
    )
    $res = Invoke-Nr -NrArgs @('sim', 'show', $SimName)
    if ($res.ExitCode -ne 0) {
        return $false
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($OutFile, ($res.Output + "`n"), $utf8NoBom)
    try {
        return (Test-JsonFromFile -FilePath $OutFile -Predicate $Predicate)
    } catch {
        return $false
    }
}

function Wait-ForSimState {
    param(
        [string]$SimName,
        [scriptblock]$Predicate,
        [string]$OutFile
    )
    for ($i = 0; $i -lt 40; $i++) {
        if (Test-SimState -SimName $SimName -Predicate $Predicate -OutFile $OutFile) {
            return $true
        }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

function Invoke-PostFlows {
    param(
        [string]$FlowFile,
        [string]$RespFile
    )
    $bytes = [System.IO.File]::ReadAllBytes($FlowFile)
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    try {
        $resp = Invoke-WebRequest -UseBasicParsing `
            -Uri "http://127.0.0.1:${NrPort}/flows" `
            -Method Post `
            -ContentType 'application/json' `
            -Headers @{ 'Node-RED-Deployment-Type' = 'full' } `
            -Body $bytes `
            -TimeoutSec 30
        [System.IO.File]::WriteAllText($RespFile, [string]$resp.Content, $utf8NoBom)
        $code = [int]$resp.StatusCode
        if ($code -lt 200 -or $code -ge 300) {
            return [pscustomobject]@{ Ok = $false; Error = ("HTTP {0}: {1}" -f $code, [string]$resp.Content) }
        }
        return [pscustomobject]@{ Ok = $true; Error = '' }
    } catch {
        return [pscustomobject]@{ Ok = $false; Error = (Get-HttpErrorText $_) }
    }
}

function Invoke-TriggerInject {
    param(
        [string]$InjectId,
        [string]$RespFile
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    try {
        $resp = Invoke-WebRequest -UseBasicParsing `
            -Uri "http://127.0.0.1:${NrPort}/inject/${InjectId}" `
            -Method Post `
            -TimeoutSec 15
        [System.IO.File]::WriteAllText($RespFile, [string]$resp.Content, $utf8NoBom)
        $code = [int]$resp.StatusCode
        if ($code -lt 200 -or $code -ge 300) {
            return [pscustomobject]@{ Ok = $false; Error = ("HTTP {0}: {1}" -f $code, [string]$resp.Content) }
        }
        return [pscustomobject]@{ Ok = $true; Error = '' }
    } catch {
        return [pscustomobject]@{ Ok = $false; Error = (Get-HttpErrorText $_) }
    }
}

function Invoke-Cleanup {
    $script:CurrentStep = 'Doctor (after) + Cleanup'
    $script:CleanupDone = $true

    if (-not $script:StartedRuntime) {
        if ($Keep) {
            Write-Output 'NOTE Doctor (after) + Cleanup: skipped (-Keep); nothing was started'
        }
        return $true
    }

    if ($Keep) {
        Pass-Step 'Doctor (after) + Cleanup' "skipped (-Keep); '$ContainerName' and simulators left running on 127.0.0.1:${NrPort} (data: $NrData)"
        return $true
    }

    $simListBefore = Invoke-Nr -NrArgs @('sim', 'list')
    if ($simListBefore.ExitCode -eq 0) {
        $stopSims = Invoke-Nr -NrArgs @('sim', 'stop', 'all')
        if ($stopSims.ExitCode -ne 0) {
            $script:StepFailed = $true
            Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "failed to stop simulators: $($stopSims.Output)"))
            return $false
        }
        $remainingRes = Invoke-Nr -NrArgs @('sim', 'list')
        if ($remainingRes.ExitCode -ne 0) {
            $script:StepFailed = $true
            Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "failed to verify simulator list: $($remainingRes.Output)"))
            return $false
        }
        $simsStillRunning = $false
        try {
            $trimmed = $remainingRes.Output.TrimStart()
            if (-not $trimmed.StartsWith('[')) {
                $simsStillRunning = $true
            } else {
                $parsed = $remainingRes.Output | ConvertFrom-Json
                if (@($parsed).Count -ne 0) {
                    $simsStillRunning = $true
                }
            }
        } catch {
            $simsStillRunning = $true
        }
        if ($simsStillRunning) {
            $script:StepFailed = $true
            Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "simulators still running after stop: $($remainingRes.Output)"))
            return $false
        }
    }

    if ($ContainerName -ne 'node-red-portable-verify') {
        $script:StepFailed = $true
        Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "refusing to remove unexpected container '$ContainerName'"))
        return $false
    }

    if (-not $script:Engine -and -not (Detect-Engine)) {
        $script:StepFailed = $true
        Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "container engine not found to remove '$ContainerName'"))
        return $false
    }

    $inspectRes = Invoke-EngineCapture -EngineArgs @('inspect', $ContainerName)
    if ($inspectRes.ExitCode -eq 0) {
        $stopRes = Invoke-Nr -NrArgs @('stop')
        if ($stopRes.ExitCode -ne 0) {
            $script:StepFailed = $true
            Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "runtime/nr.ps1 stop failed: $($stopRes.Output)"))
            return $false
        }

        $rmRes = Invoke-EngineCapture -EngineArgs @('rm', '-f', $ContainerName)
        if ($rmRes.ExitCode -ne 0) {
            $script:StepFailed = $true
            Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "failed to remove container '$ContainerName': $($rmRes.Output)"))
            return $false
        }
    }

    $postStatus = Invoke-Nr -NrArgs @('status')
    if ($postStatus.ExitCode -ne 0) {
        $script:StepFailed = $true
        Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "runtime/nr.ps1 status failed after cleanup: $($postStatus.Output)"))
        return $false
    }

    $escapedName = [regex]::Escape($ContainerName)
    if ($postStatus.Output -match "(?m)^Container:\s+${escapedName}\s+\(running") {
        $script:StepFailed = $true
        Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "container '$ContainerName' is still running after stop/rm"))
        return $false
    }

    if ($postStatus.Output -notmatch "(?m)^Container:\s+${escapedName}\s+\(not created\)\r?$") {
        $script:StepFailed = $true
        Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "container '$ContainerName' still exists after removal: $($postStatus.Output)"))
        return $false
    }

    $stillResponding = $false
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:${NrPort}/settings" -Method Get -TimeoutSec 2
        $code = [int]$resp.StatusCode
        if ($code -ge 200 -and $code -lt 300) {
            $stillResponding = $true
        }
    } catch {
        $stillResponding = $false
    }
    if ($stillResponding) {
        $script:StepFailed = $true
        Write-Output ("FAIL Doctor (after) + Cleanup: {0}" -f (Format-SingleLine "Node-RED HTTP API still responding on 127.0.0.1:${NrPort}"))
        return $false
    }

    Pass-Step 'Doctor (after) + Cleanup' "stopped sims, stopped and removed '$ContainerName'; confirmed nothing left running"
    return $true
}

function Invoke-StepLaunch {
    $script:CurrentStep = 'Launch'

    if ($ContainerName -ne 'node-red-portable-verify') {
        Fail-Step 'Launch' "refusing to use unexpected container name '$ContainerName'"
    }

    if ($NrPort -notmatch '^[1-9][0-9]{3,4}$') {
        Fail-Step 'Launch' "NR_PORT must be an integer 1024-65535 without leading zeros (got '$NrPort')"
    }
    $portNum = [int]$NrPort
    if ($portNum -lt 1024 -or $portNum -gt 65535) {
        Fail-Step 'Launch' "NR_PORT out of range 1024-65535 (got '$NrPort')"
    }

    if (-not (Detect-Engine)) {
        Fail-Step 'Launch' "container engine not found (CONTAINER_ENGINE='$($env:CONTAINER_ENGINE)', podman/docker unavailable)"
    }

    if (-not (Test-Path -LiteralPath $NrScript -PathType Leaf)) {
        Fail-Step 'Launch' "runtime CLI not found at $NrScript"
    }
    if (-not (Test-Path -LiteralPath $Fixture -PathType Leaf)) {
        Fail-Step 'Launch' "flow fixture not found at $Fixture"
    }

    try {
        New-Item -ItemType Directory -Force -Path (Join-Path $NrData 'panels') | Out-Null
    } catch {
        Fail-Step 'Launch' "failed to seed temp data directory at $NrData"
    }

    $preStatus = Invoke-Nr -NrArgs @('status')
    if ($preStatus.ExitCode -ne 0) {
        Fail-Step 'Launch' "runtime/nr.ps1 status failed: $($preStatus.Output)"
    }

    $escapedName = [regex]::Escape($ContainerName)
    $isRunning = $preStatus.Output -match "(?m)^Container:\s+${escapedName}\s+\(running"
    $isNotCreated = $preStatus.Output -match "(?m)^Container:\s+${escapedName}\s+\(not created\)\r?$"

    if ($isRunning) {
        if (-not $Force) {
            Fail-Step 'Launch' "container '$ContainerName' is already running (pass -Force to replace it)"
        }
        if ($ContainerName -ne 'node-red-portable-verify') {
            Fail-Step 'Launch' "refusing to stop unexpected container '$ContainerName'"
        }
        $preStop = Invoke-Nr -NrArgs @('stop')
        if ($preStop.ExitCode -ne 0) {
            Fail-Step 'Launch' "failed to stop pre-existing container under -Force: $($preStop.Output)"
        }
        $preRm = Invoke-EngineCapture -EngineArgs @('rm', '-f', $ContainerName)
        if ($preRm.ExitCode -ne 0) {
            Fail-Step 'Launch' "failed to remove pre-existing container under -Force: $($preRm.Output)"
        }
    } elseif ($Force -and -not $isNotCreated) {
        if ($ContainerName -ne 'node-red-portable-verify') {
            Fail-Step 'Launch' "refusing to remove unexpected container '$ContainerName'"
        }
        $preRm = Invoke-EngineCapture -EngineArgs @('rm', '-f', $ContainerName)
        if ($preRm.ExitCode -ne 0) {
            Fail-Step 'Launch' "failed to remove pre-existing container under -Force: $($preRm.Output)"
        }
    }

    $script:StartedRuntime = $true
    $startRes = Invoke-Nr -NrArgs @('start')
    if ($startRes.ExitCode -ne 0) {
        Fail-Step 'Launch' "runtime/nr.ps1 start failed: $($startRes.Output)"
    }

    Pass-Step 'Launch' "started '$ContainerName' on 127.0.0.1:${NrPort}"
}

function Invoke-StepDoctorBefore {
    $script:CurrentStep = 'Doctor (before)'

    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $ready = $false
    $settingsFile = Join-Path $WorkDir 'settings.json'
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:${NrPort}/settings" -Method Get -TimeoutSec 2
            $code = [int]$resp.StatusCode
            if ($code -ge 200 -and $code -lt 300) {
                [System.IO.File]::WriteAllText($settingsFile, [string]$resp.Content, $utf8NoBom)
                $null = ([string]$resp.Content | ConvertFrom-Json)
                $ready = $true
                break
            }
        } catch {
            Start-Sleep -Seconds 1
            continue
        }
        Start-Sleep -Seconds 1
    }

    if (-not $ready) {
        Fail-Step 'Doctor (before)' "Node-RED admin API did not respond with HTTP 200 JSON on 127.0.0.1:${NrPort}/settings within 60s"
    }

    $profilesRes = Invoke-Nr -NrArgs @('sim', 'profiles')
    if ($profilesRes.ExitCode -ne 0) {
        Fail-Step 'Doctor (before)' "device-sim profiles check failed: $($profilesRes.Output)"
    }

    $required = @('nhd-ctl', 'apo-vx20', 'sw-640l', 'cam-420', 'mx-0404-scl')
    try {
        if (-not $profilesRes.Output.TrimStart().StartsWith('[')) {
            Fail-Step 'Doctor (before)' 'device-sim plugin profile check failed: response is not a JSON list'
        }
        $data = $profilesRes.Output | ConvertFrom-Json
        $found = @{}
        foreach ($item in @($data)) {
            if ($null -ne $item -and $null -ne $item.PSObject.Properties['id'] -and $item.id) {
                $found[[string]$item.id] = $true
            }
        }
        $missing = [System.Collections.Generic.List[string]]::new()
        foreach ($p in $required) {
            if (-not $found.ContainsKey($p)) {
                $missing.Add($p)
            }
        }
        if ($missing.Count -gt 0) {
            Fail-Step 'Doctor (before)' ("device-sim plugin profile check failed: missing profiles: " + ($missing -join ', '))
        }
    } catch {
        if ($script:StepFailed) {
            throw
        }
        Fail-Step 'Doctor (before)' "device-sim plugin profile check failed: $($_.Exception.Message)"
    }

    Pass-Step 'Doctor (before)' "admin API ready on 127.0.0.1:${NrPort} and 5 device-sim profiles loaded"
}

function Invoke-StepDrive {
    $script:CurrentStep = 'Drive'

    $stopPrev = Invoke-Nr -NrArgs @('sim', 'stop', 'all')
    if ($stopPrev.ExitCode -ne 0) {
        Fail-Step 'Drive' "failed to clear existing simulators: $($stopPrev.Output)"
    }

    $startNhd = Invoke-Nr -NrArgs @('sim', 'start', 'nhd-ctl')
    if ($startNhd.ExitCode -ne 0) {
        Fail-Step 'Drive' "failed to start nhd-ctl simulator: $($startNhd.Output)"
    }
    $startApo = Invoke-Nr -NrArgs @('sim', 'start', 'apo-vx20')
    if ($startApo.ExitCode -ne 0) {
        Fail-Step 'Drive' "failed to start apo-vx20 simulator: $($startApo.Output)"
    }

    $simsListRes = Invoke-Nr -NrArgs @('sim', 'list')
    if ($simsListRes.ExitCode -ne 0) {
        Fail-Step 'Drive' "failed to list simulators: $($simsListRes.Output)"
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $WorkDir 'sims-before-deploy.json'), ($simsListRes.Output + "`n"), $utf8NoBom)

    $byName = @{}
    try {
        $sims = $simsListRes.Output | ConvertFrom-Json
        foreach ($s in @($sims)) {
            if ($null -ne $s -and $null -ne $s.PSObject.Properties['name'] -and $s.name) {
                $byName[[string]$s.name] = $s
            }
        }
        foreach ($req in @('nhd-ctl', 'apo-vx20')) {
            if (-not $byName.ContainsKey($req) -or -not $byName[$req].host -or $null -eq $byName[$req].port) {
                Fail-Step 'Drive' "unexpected sim list output: missing simulator entry for $req"
            }
        }
    } catch {
        if ($script:StepFailed) {
            throw
        }
        Fail-Step 'Drive' "unexpected sim list output: $($_.Exception.Message)"
    }

    $script:NhdHost = [string]$byName['nhd-ctl'].host
    $script:NhdPort = [string]$byName['nhd-ctl'].port
    $script:ApoHost = [string]$byName['apo-vx20'].host
    $script:ApoPort = [string]$byName['apo-vx20'].port

    $nhdBeforeOk = Test-SimState -SimName 'nhd-ctl' -OutFile (Join-Path $WorkDir 'nhd-ctl-before.json') -Predicate {
        param($d)
        return ($d.state.video.DISPLAY1 -eq 'NULL')
    }
    if (-not $nhdBeforeOk) {
        Fail-Step 'Drive' 'unexpected initial nhd-ctl state (expected video.DISPLAY1 == NULL)'
    }

    $apoBeforeOk = Test-SimState -SimName 'apo-vx20' -OutFile (Join-Path $WorkDir 'apo-vx20-before.json') -Predicate {
        param($d)
        return ([int]$d.state.volume -eq 80)
    }
    if (-not $apoBeforeOk) {
        Fail-Step 'Drive' 'unexpected initial apo-vx20 state (expected volume == 80)'
    }

    $deployedFlowPath = Join-Path $WorkDir 'deployed-flow.json'
    try {
        $rawFlow = [System.IO.File]::ReadAllText($Fixture, [System.Text.Encoding]::UTF8)
        $flow = $rawFlow | ConvertFrom-Json
        $repl = @{
            'NHD_IP'   = $script:NhdHost
            'NHD_PORT' = $script:NhdPort
            'APO_IP'   = $script:ApoHost
            'APO_PORT' = $script:ApoPort
        }
        $updated = $false
        foreach ($node in @($flow)) {
            if ($node.type -eq 'tab' -and $null -ne $node.PSObject.Properties['env'] -and $node.env) {
                foreach ($entry in @($node.env)) {
                    if ($null -ne $entry -and $null -ne $entry.PSObject.Properties['name'] -and $repl.ContainsKey([string]$entry.name)) {
                        $entry.value = $repl[[string]$entry.name]
                        $entry.type = 'str'
                        $updated = $true
                    }
                }
            }
        }
        if (-not $updated) {
            throw 'no tab env vars found in fixture'
        }
        $flowJson = ($flow | ConvertTo-Json -Depth 20) + "`n"
        [System.IO.File]::WriteAllText($deployedFlowPath, $flowJson, $utf8NoBom)
    } catch {
        Fail-Step 'Drive' "failed to prepare flow fixture: $($_.Exception.Message)"
    }

    $deployRes = Invoke-PostFlows -FlowFile $deployedFlowPath -RespFile (Join-Path $WorkDir 'deploy-resp.txt')
    if (-not $deployRes.Ok) {
        Fail-Step 'Drive' "POST /flows failed: $($deployRes.Error)"
    }

    $injNhd = Invoke-TriggerInject -InjectId 'vr_nhd_inj' -RespFile (Join-Path $WorkDir 'inj-nhd.txt')
    if (-not $injNhd.Ok) {
        Fail-Step 'Drive' "POST /inject/vr_nhd_inj failed: $($injNhd.Error)"
    }
    $injApo = Invoke-TriggerInject -InjectId 'vr_apo_inj' -RespFile (Join-Path $WorkDir 'inj-apo.txt')
    if (-not $injApo.Ok) {
        Fail-Step 'Drive' "POST /inject/vr_apo_inj failed: $($injApo.Error)"
    }

    $nhdMidOk = Wait-ForSimState -SimName 'nhd-ctl' -OutFile (Join-Path $WorkDir 'nhd-ctl-mid.json') -Predicate {
        param($d)
        return ($d.state.video.DISPLAY1 -eq 'SOURCE1')
    }
    if (-not $nhdMidOk) {
        Fail-Step 'Drive' 'nhd-ctl state did not change to video.DISPLAY1=SOURCE1 after inject'
    }

    $apoMidOk = Wait-ForSimState -SimName 'apo-vx20' -OutFile (Join-Path $WorkDir 'apo-vx20-mid.json') -Predicate {
        param($d)
        return ([int]$d.state.volume -eq 82)
    }
    if (-not $apoMidOk) {
        Fail-Step 'Drive' 'apo-vx20 state did not change to volume=82 after inject'
    }

    $redeployRes = Invoke-PostFlows -FlowFile $deployedFlowPath -RespFile (Join-Path $WorkDir 'redeploy-resp.txt')
    if (-not $redeployRes.Ok) {
        Fail-Step 'Drive' "redeploy POST /flows failed: $($redeployRes.Error)"
    }

    $simsAfterRes = Invoke-Nr -NrArgs @('sim', 'list')
    if ($simsAfterRes.ExitCode -ne 0) {
        Fail-Step 'Drive' "sim list failed after redeploy: $($simsAfterRes.Output)"
    }
    $surviveOk = $false
    try {
        $simsAfter = $simsAfterRes.Output | ConvertFrom-Json
        $afterByName = @{}
        foreach ($s in @($simsAfter)) {
            if ($null -ne $s -and $null -ne $s.PSObject.Properties['name'] -and $s.name) {
                $afterByName[[string]$s.name] = $s
            }
        }
        if ($afterByName.ContainsKey('nhd-ctl') -and $afterByName.ContainsKey('apo-vx20') -and
            ([string]$afterByName['nhd-ctl'].host -eq $script:NhdHost) -and
            ([string]$afterByName['nhd-ctl'].port -eq $script:NhdPort) -and
            ([string]$afterByName['apo-vx20'].host -eq $script:ApoHost) -and
            ([string]$afterByName['apo-vx20'].port -eq $script:ApoPort)) {
            $surviveOk = $true
        }
    } catch {
        $surviveOk = $false
    }
    if (-not $surviveOk) {
        Fail-Step 'Drive' 'simulators did not survive redeploy with same host/port'
    }

    $nhdAfterOk = Test-SimState -SimName 'nhd-ctl' -OutFile (Join-Path $WorkDir 'nhd-ctl-after.json') -Predicate {
        param($d)
        return ($d.state.video.DISPLAY1 -eq 'SOURCE1')
    }
    if (-not $nhdAfterOk) {
        Fail-Step 'Drive' 'nhd-ctl state lost across redeploy'
    }

    $apoRedeployOk = Test-SimState -SimName 'apo-vx20' -OutFile (Join-Path $WorkDir 'apo-vx20-redeploy.json') -Predicate {
        param($d)
        return ([int]$d.state.volume -eq 82)
    }
    if (-not $apoRedeployOk) {
        Fail-Step 'Drive' 'apo-vx20 state lost across redeploy'
    }

    # HOLD: apo-vx20 profile enforces minGapMs = 900 ms between commands.
    Start-Sleep -Seconds 1
    $injApo2 = Invoke-TriggerInject -InjectId 'vr_apo_inj' -RespFile (Join-Path $WorkDir 'inj-apo-2.txt')
    if (-not $injApo2.Ok) {
        Fail-Step 'Drive' "post-redeploy POST /inject/vr_apo_inj failed: $($injApo2.Error)"
    }

    $apoAfterOk = Wait-ForSimState -SimName 'apo-vx20' -OutFile (Join-Path $WorkDir 'apo-vx20-after.json') -Predicate {
        param($d)
        return ([int]$d.state.volume -eq 84)
    }
    if (-not $apoAfterOk) {
        Fail-Step 'Drive' 'apo-vx20 did not respond after redeploy (expected volume=84)'
    }

    $statusRes = Invoke-Nr -NrArgs @('status')
    if ($statusRes.ExitCode -ne 0) {
        Fail-Step 'Drive' "runtime/nr.ps1 status failed: $($statusRes.Output)"
    }
    [System.IO.File]::WriteAllText((Join-Path $WorkDir 'nr-status.txt'), ($statusRes.Output + "`n"), $utf8NoBom)

    Pass-Step 'Drive' "nhd-ctl ($($script:NhdHost):$($script:NhdPort) DISPLAY1=SOURCE1) and apo-vx20 ($($script:ApoHost):$($script:ApoPort) volume 80->82->84) updated and survived redeploy"
}

function Invoke-StepEvidence {
    $script:CurrentStep = 'Evidence'

    $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + 'Z'
    $script:EvidenceDir = Join-Path $EvidenceRoot $stamp
    if (Test-Path -LiteralPath $script:EvidenceDir) {
        $script:EvidenceDir = Join-Path $EvidenceRoot ("{0}-{1}" -f $stamp, $PID)
    }

    try {
        New-Item -ItemType Directory -Force -Path $script:EvidenceDir | Out-Null
    } catch {
        Fail-Step 'Evidence' "could not create evidence directory $($script:EvidenceDir)"
    }

    $files = @(
        'nr-status.txt',
        'nhd-ctl-before.json',
        'nhd-ctl-after.json',
        'apo-vx20-before.json',
        'apo-vx20-after.json',
        'deployed-flow.json'
    )
    foreach ($f in $files) {
        Copy-Item -LiteralPath (Join-Path $WorkDir $f) -Destination (Join-Path $script:EvidenceDir $f) -Force
    }

    $osDesc = [System.Environment]::OSVersion.VersionString
    try {
        $riType = [type]'System.Runtime.InteropServices.RuntimeInformation'
        if ($null -ne $riType) {
            $osDesc = "$($riType::OSDescription) ($([System.Environment]::OSVersion.VersionString))"
        }
    } catch {
        $osDesc = [System.Environment]::OSVersion.VersionString
    }

    $archDesc = ''
    try {
        $riType = [type]'System.Runtime.InteropServices.RuntimeInformation'
        if ($null -ne $riType) {
            $archDesc = $riType::OSArchitecture.ToString()
        }
    } catch {
        $archDesc = ''
    }
    if (-not $archDesc) {
        $archDesc = if ($env:PROCESSOR_ARCHITECTURE) { $env:PROCESSOR_ARCHITECTURE } else { 'unknown' }
    }

    $psEditionProp = $PSVersionTable.PSObject.Properties['PSEdition']
    $psEdition = if ($psEditionProp -and $psEditionProp.Value) { " ($($psEditionProp.Value))" } else { '' }
    $shellDesc = "PowerShell $($PSVersionTable.PSVersion)$psEdition"

    $engineVerRes = Invoke-EngineCapture -EngineArgs @('--version')
    $engineVer = 'unknown'
    if ($engineVerRes.ExitCode -eq 0 -and $engineVerRes.Output) {
        $firstLine = ($engineVerRes.Output -split "[\r\n]+")[0].Trim()
        if ($firstLine) {
            $engineVer = $firstLine
        }
    }

    $nrVer = 'unknown'
    $gitCmd = Get-Command -Name 'git' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($gitCmd -and (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) {
        $gitDesc = Invoke-ProcessCapture -Executable $gitCmd.Source -Arguments @('-C', $RepoRoot, 'describe', '--tags', '--always', '--dirty')
        if ($gitDesc.ExitCode -eq 0 -and $gitDesc.Output) {
            $nrVer = $gitDesc.Output
        } else {
            $gitSha = Invoke-ProcessCapture -Executable $gitCmd.Source -Arguments @('-C', $RepoRoot, 'rev-parse', '--short', 'HEAD')
            if ($gitSha.ExitCode -eq 0 -and $gitSha.Output) {
                $nrVer = $gitSha.Output
            }
        }
    }

    $dateUtc = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    $platformText = @"
OS:         $osDesc
Arch:       $archDesc
Shell:      $shellDesc
Engine:     $($script:Engine) ($engineVer)
nr version: $nrVer
NR_PORT:    $NrPort
Date (UTC): $dateUtc
"@
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $script:EvidenceDir 'platform.txt'), ($platformText.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

    $keepNum = if ($Keep) { 1 } else { 0 }
    $forceNum = if ($Force) { 1 } else { 0 }
    $summary = @"
node-red-portable end-to-end verification
Timestamp (UTC): $stamp
Container:       $ContainerName
NR_PORT:         $NrPort
NR_DATA:         $NrData
Keep mode:       $keepNum
Force mode:      $forceNum

Simulators:
  nhd-ctl:  $($script:NhdHost):$($script:NhdPort)
    before: video.DISPLAY1 = NULL
    after:  video.DISPLAY1 = SOURCE1
  apo-vx20: $($script:ApoHost):$($script:ApoPort)
    before: volume = 80
    after:  volume = 84 (80 -> 82 before redeploy, 82 preserved across redeploy, 82 -> 84 after redeploy)

Files:
  nr-status.txt
  nhd-ctl-before.json
  nhd-ctl-after.json
  apo-vx20-before.json
  apo-vx20-after.json
  deployed-flow.json
  platform.txt
  summary.txt
"@
    [System.IO.File]::WriteAllText((Join-Path $script:EvidenceDir 'summary.txt'), ($summary.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

    $evBase = Split-Path -Leaf $script:EvidenceDir
    $osTag = 'unknown'
    if ($script:OnWindows) {
        $osTag = 'windows'
    } elseif ([bool](Get-Variable -Name IsMacOS -ValueOnly -ErrorAction SilentlyContinue)) {
        $osTag = 'macos'
    } elseif ([bool](Get-Variable -Name IsLinux -ValueOnly -ErrorAction SilentlyContinue)) {
        $osTag = 'linux'
    }
    $engBase = [System.IO.Path]::GetFileNameWithoutExtension($script:Engine)
    $engTag = ($engBase.ToLowerInvariant() -replace '[^a-z0-9_-]', '')
    if (-not $engTag) {
        $engTag = 'unknown'
    }

    $archiveName = "{0}-{1}-{2}.zip" -f $evBase, $osTag, $engTag
    $archivePath = Join-Path $EvidenceRoot $archiveName
    try {
        Compress-Archive -LiteralPath $script:EvidenceDir -DestinationPath $archivePath -Force
    } catch {
        Fail-Step 'Evidence' "failed to create evidence archive ${archiveName}: $($_.Exception.Message)"
    }

    $script:EvidenceArchive = "tests/evidence/$archiveName"
    $relDir = "tests/evidence/$evBase"
    Pass-Step 'Evidence' "wrote $relDir and packed $($script:EvidenceArchive)"
}

$exitCode = 1
Push-Location -LiteralPath $RepoRoot
try {
    $env:NR_CONTAINER = $ContainerName
    $env:NR_PORT = $NrPort
    $env:NR_DATA = $NrData
    try {
        Invoke-StepLaunch
        Invoke-StepDoctorBefore
        Invoke-StepDrive
        Invoke-StepEvidence
        $cleanupOk = Invoke-Cleanup
        if ($cleanupOk) {
            $script:OverallOk = $true
        }
    } catch {
        if (-not $script:StepFailed) {
            $script:StepFailed = $true
            Write-Output ("FAIL {0}: {1}" -f $script:CurrentStep, (Format-SingleLine "unexpected error ($($_.Exception.Message))"))
        }
    } finally {
        $finalCleanupOk = $true
        if (-not $script:CleanupDone) {
            $finalCleanupOk = Invoke-Cleanup
        }
        if (Test-Path -LiteralPath $WorkDir) {
            Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ((-not $Keep -or -not $script:StartedRuntime) -and (Test-Path -LiteralPath $NrData)) {
            Remove-Item -LiteralPath $NrData -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ($script:OverallOk -and $finalCleanupOk -and -not $script:StepFailed) {
            Write-Output 'VERIFY PASS'
            $exitCode = 0
        } else {
            Write-Output 'VERIFY FAIL'
            $exitCode = 1
        }
        if ($script:EvidenceArchive) {
            Write-Output "Send this file back: $($script:EvidenceArchive)"
        }
    }
} finally {
    Pop-Location
    if ($null -eq $script:SavedEnv['NR_CONTAINER']) { Remove-Item -Path 'Env:NR_CONTAINER' -ErrorAction SilentlyContinue } else { $env:NR_CONTAINER = $script:SavedEnv['NR_CONTAINER'] }
    if ($null -eq $script:SavedEnv['NR_PORT']) { Remove-Item -Path 'Env:NR_PORT' -ErrorAction SilentlyContinue } else { $env:NR_PORT = $script:SavedEnv['NR_PORT'] }
    if ($null -eq $script:SavedEnv['NR_DATA']) { Remove-Item -Path 'Env:NR_DATA' -ErrorAction SilentlyContinue } else { $env:NR_DATA = $script:SavedEnv['NR_DATA'] }
}
exit $exitCode
