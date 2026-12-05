[CmdletBinding()]
param([switch]$VerifyOnly,[string]$TestExecutable)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$bridge=Join-Path $PSScriptRoot 'komorebi-cloud.mjs'
$base='http://127.0.0.1:20741'
$exe=Join-Path $root 'src-tauri\target\debug\komorebi.exe'
$appData=Join-Path $env:APPDATA 'app.komorebi.desktop'
$settings=Join-Path $appData 'settings.json'
$backup=Join-Path $appData ('settings.before-komorebi-cloud.'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.json')
if($TestExecutable){$exe=$TestExecutable}
if(-not (Test-Path -LiteralPath $exe -PathType Leaf)){throw 'Build Komorebi before launching.'}
function Test-Bridge {
  try {return (Invoke-RestMethod "$base/health" -TimeoutSec 2).app -eq 'komorebi-cloud'}
  catch {return $false}
}
if(-not (Test-Bridge)) {
  $node=(Get-Command node.exe -ErrorAction Stop).Source
  $logs=Join-Path $env:LOCALAPPDATA 'Komorebi\logs'
  New-Item -ItemType Directory -Force $logs | Out-Null
  Start-Process -FilePath $node -ArgumentList ('"'+$bridge+'"') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs 'cloud-bridge.log') -RedirectStandardError (Join-Path $logs 'cloud-bridge-error.log')
  for($i=0;$i -lt 20 -and -not (Test-Bridge);$i++){Start-Sleep -Milliseconds 250}
  if(-not (Test-Bridge)){throw 'Komorebi cloud bridge did not start.'}
}

# Optional Live sidecar. A failure leaves the existing microphone path available.
try {
  $liveHealth=Invoke-RestMethod 'http://127.0.0.1:20742/health' -TimeoutSec 1
} catch {$liveHealth=$null}
if(-not $liveHealth -and -not (Get-NetTCPConnection -LocalPort 20742 -State Listen -ErrorAction SilentlyContinue)){
  $liveNode=(Get-Command node.exe -ErrorAction Stop).Source
  $liveScript=Join-Path $PSScriptRoot 'komorebi-live.mjs'
  if(Test-Path -LiteralPath $liveScript -PathType Leaf){
    Start-Process -FilePath $liveNode -ArgumentList ('"'+$liveScript+'"') -WorkingDirectory $root -WindowStyle Hidden
  }
}

# Approved local backups are kept ready; only the terminal fallback sends a request to them.
try {
  $modelFile=Join-Path $env:LOCALAPPDATA 'Komorebi\mila-silero-cpu\v5_cis_base.pt'
  $sileroPath=Join-Path $PSScriptRoot 'mila-silero-cpu.py'
  $sileroPython='C:\Program Files\Python312\python.exe'
  if((Test-Path -LiteralPath $modelFile) -and (Test-Path -LiteralPath $sileroPath) -and (Test-Path -LiteralPath $sileroPython) -and -not (Get-NetTCPConnection -LocalPort 20744 -State Listen -ErrorAction SilentlyContinue)){
    $dir=Split-Path -Parent $modelFile
    Start-Process -FilePath $sileroPython -ArgumentList "-X utf8 `"$sileroPath`"" -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $dir 'silero-cpu.log') -RedirectStandardError (Join-Path $dir 'silero-cpu-error.log')
  }
} catch {}
try {
  if(-not (Get-NetTCPConnection -LocalPort 20743 -State Listen -ErrorAction SilentlyContinue)){
    $liquidPath=Join-Path $PSScriptRoot 'start-mila-liquid-cpu.ps1'
    if(Test-Path -LiteralPath $liquidPath){
      $pwsh=(Get-Command pwsh.exe -ErrorAction Stop).Source
      Start-Process -FilePath $pwsh -ArgumentList "-NoProfile -File `"$liquidPath`" -Threads 2" -WorkingDirectory $root -WindowStyle Hidden
    }
  }
} catch {}
if($VerifyOnly){return}
if(Get-Process -Name komorebi -ErrorAction SilentlyContinue){throw 'Close the running Komorebi window first, then open the cloud shortcut.'}
if(-not (Test-Path -LiteralPath $settings -PathType Leaf)){throw 'Existing Komorebi settings not found.'}
$s=Get-Content -Raw -Encoding UTF8 -LiteralPath $settings | ConvertFrom-Json -AsHashtable
if($s['faster_whisper_url'] -ne $base -or $s['sovits_endpoint'] -ne $base){
  Copy-Item -LiteralPath $settings -Destination $backup
  $s['faster_whisper_enabled']=$true
  $s['faster_whisper_url']=$base
  $s['faster_whisper_model']='gemini-3.5-transcribe'
  $s['faster_whisper_language']='ru'
  $s['deepgram_enabled']=$false
  $s['openrouter_stt_enabled']=$false
  $s['tts_provider']='sovits' # existing WAV connector; inference comes from Gemini in the bridge
  $s['sovits_endpoint']=$base
  $s['sovits_text_lang']='ru'
  $s['tts_enabled']=$true
  $s['mode']='cloud'
  $s['openrouter_model']='komorebi-chat'
  $s['classifier_model']='komorebi-fast'
  $s['game_coach_model']='komorebi-vision'
  $s['game_coach_use_vision']=$true
  # The first cloud launch is opt-in per capture. Existing settings are backed up.
  $s['auto_screen_watch_enabled']=$false
  $s['auto_listen']=$false
  $s['listen_enabled']=$false
  $s['game_coach_enabled']=$false
  $temp="$settings.pending"
  [IO.File]::WriteAllText($temp,($s|ConvertTo-Json -Depth 40),[Text.UTF8Encoding]::new($false))
  [IO.File]::Replace($temp,$settings,("$backup.atomic"))
}
$env:KOMOREBI_CLOUD_URL="$base/v1/chat/completions"
Start-Process -FilePath $exe -WorkingDirectory $root
