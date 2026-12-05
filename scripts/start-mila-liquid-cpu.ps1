[CmdletBinding(DefaultParameterSetName='Start')]
param(
    [Parameter(ParameterSetName='Stop',Mandatory)][switch]$Stop,
    [Parameter(ParameterSetName='Status',Mandatory)][switch]$Status,
    [Parameter(ParameterSetName='Start')][ValidateRange(1,4)][int]$Threads=2
)
$ErrorActionPreference='Stop'
$root=$env:MILA_LIQUID_ROOT
if (-not $root) { throw 'Set MILA_LIQUID_ROOT to the local CPU model installation.' }
$exe=Join-Path $root 'runtime\llama-b12024\llama-server.exe'
$models=Join-Path $root 'models\liquid-lfm3-vl-2b-cpu'
$model=Join-Path $models 'LFM3-VL-2B-Q4_K_M.gguf'
$projector=Join-Path $models 'mmproj-LFM3-VL-2B-Q8_0.gguf'
$alias='mila-liquid-vl-cpu'
$port=20743
$url="http://127.0.0.1:$port"
$stateDir=Join-Path $env:LOCALAPPDATA 'Komorebi\mila-liquid-cpu'
$stateFile=Join-Path $stateDir 'server.json'
$identity=@('--host 127.0.0.1',"--port $port","--alias $alias",'--device none','--n-gpu-layers 0','--no-mmproj-offload',$model,$projector)

function Get-ListenerIds {
    @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
}
function Get-OwnProcess {
    if (!(Test-Path -LiteralPath $stateFile -PathType Leaf)){return $null}
    try {
        $state=Get-Content -Raw -LiteralPath $stateFile | ConvertFrom-Json
        if($state.owner -ne $alias -or [int]$state.port -ne $port -or [int]$state.pid -lt 1){return $null}
        $proc=Get-Process -Id ([int]$state.pid) -ErrorAction SilentlyContinue
        if (!$proc -or $proc.HasExited -or $proc.Path -ne $exe -or
            $proc.StartTime.ToUniversalTime().Ticks.ToString() -ne [string]$state.startUtcTicks){return $null}
        $details=Get-CimInstance Win32_Process -Filter ('ProcessId='+$proc.Id)
        $cmd=$details.CommandLine
        if (!$cmd){return $null}
        foreach($literal in $identity){if($cmd.IndexOf($literal,[StringComparison]::OrdinalIgnoreCase) -lt 0){return $null}}
        return $proc
    } catch {return $null}
}
function Test-OwnHealth([int]$processId) {
    $owners=@(Get-ListenerIds)
    if($owners.Count -ne 1 -or $owners[0] -ne $processId){return $false}
    try{
       $health=Invoke-RestMethod "$url/health" -TimeoutSec 2
       if($health.status -ne 'ok'){return $false}
       $catalog=Invoke-RestMethod "$url/v1/models" -TimeoutSec 2
       return @($catalog.data | Where-Object id -eq $alias).Count -gt 0
    }catch{return $false}
}
function Write-Status([string]$state,[object]$processId=$null){
    [pscustomobject]@{Status=$state;PID=$processId;Endpoint="$url/v1";Model=$alias;CPUOnly=$true}
}
$mutex=New-Object System.Threading.Mutex($false,'Local\GLFire-Komorobi-Mila-Liquid-20743')
$lock=$false
try {
    try{$lock=$mutex.WaitOne([TimeSpan]::FromSeconds(5))}
    catch [System.Threading.AbandonedMutexException] {$lock=$true}
    if(!$lock){throw 'Another Mila CPU launcher is already busy.'}
    $own=Get-OwnProcess
    $owners=@(Get-ListenerIds)
    if ($Status) {
        if ($own -and (Test-OwnHealth $own.Id)){Write-Status 'ready' $own.Id}
        elseif($own){Write-Status 'not-ready' $own.Id}
        elseif($owners.Count -gt 0){Write-Status 'port-in-use' ($owners -join ',')}
        else{Write-Status 'stopped'}
        return
    }
    if ($Stop) {
        if (!$own){
            if ($owners.Count -gt 0){throw "Port $port is in use, but the process is not owned by this launcher. Nothing was stopped."}
            Write-Status 'stopped'
            return
        }
        if(@($owners | Where-Object {$_ -ne $own.Id}).Count -gt 0){throw "Unrelated listener on port $port. Nothing was stopped."}
        if(!$own.HasExited){$own.Kill();if(!$own.WaitForExit(6000)){throw 'The verified Mila CPU process did not stop.'}}
        if(Test-Path -LiteralPath $stateFile -PathType Leaf){Remove-Item -LiteralPath $stateFile}
        Write-Status 'stopped' $own.Id
        return
    }
    if ($own -and (Test-OwnHealth $own.Id)){Write-Status 'ready' $own.Id;return}
    if ($own){throw "The verified Mila CPU process is still starting or unhealthy (PID $($own.Id)). Check -Status and restart explicitly if needed."}
    if ($owners.Count -gt 0){throw "Port $port is occupied by a different or unverified process. Nothing was changed."}
    foreach($required in @($exe,$model,$projector)){
        if(!(Test-Path -LiteralPath $required -PathType Leaf)){throw "Mila CPU file missing: $required"}
    }
    if((Get-Item -LiteralPath $model).Length -ne 1099627808 -or (Get-Item -LiteralPath $projector).Length -ne 203031872){
        throw 'Model or projector length does not match the verified Liquid model files.'
    }
    New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    $args=@('--model',('"'+$model+'"'),'--mmproj',('"'+$projector+'"'),'--host','127.0.0.1','--port',"$port",'--alias',$alias,
        '--device','none','--n-gpu-layers','0','--no-mmproj-offload','--threads',"$Threads",'--threads-batch',"$Threads",
        '--parallel','1','--ctx-size','1536','--reasoning','off','--no-warmup')
    $start=New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName=$exe
    $start.Arguments=$args -join ' '
    $start.WorkingDirectory=Split-Path -Parent $exe
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.EnvironmentVariables['CUDA_VISIBLE_DEVICES']='-1'
    $proc=[System.Diagnostics.Process]::Start($start)
    try{
        $proc.PriorityClass=[System.Diagnostics.ProcessPriorityClass]::BelowNormal
        $meta=[ordered]@{owner=$alias;pid=$proc.Id;port=$port;startUtcTicks=$proc.StartTime.ToUniversalTime().Ticks.ToString();threads=$Threads}
        [IO.File]::WriteAllText($stateFile,($meta|ConvertTo-Json -Compress))
        $deadline=[DateTime]::UtcNow.AddSeconds(22)
        do {
            if ($proc.HasExited){throw "Mila CPU server exited (code $($proc.ExitCode))."}
            if (Test-OwnHealth $proc.Id){Write-Status 'ready' $proc.Id;return}
            Start-Sleep -Milliseconds 250
        }while([DateTime]::UtcNow -lt $deadline)
        throw 'Mila CPU server did not become ready in 22 seconds.'
    }catch{
        # This Process handle is from this start attempt, not a discovered PID.
        if(!$proc.HasExited){$proc.Kill();[void]$proc.WaitForExit(6000)}
        if(Test-Path -LiteralPath $stateFile -PathType Leaf){Remove-Item -LiteralPath $stateFile}
        throw
    }
}finally{
    if($lock){$mutex.ReleaseMutex()}
    $mutex.Dispose()
}
