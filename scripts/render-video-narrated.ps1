<#
  带中文旁白的演示视频（v1.1）。和 render-video.ps1 一样，每一帧都是同一份 HTML
  在确定参数下渲染出来的；区别是画面时长跟着旁白音频走，音频由 text_to_audio_plus
  生成，分段存成 out/vo/seg1..6.wav。

  为什么按音频排片：静音版靠猜时长，配音版每个镜头的长度 = 那段话的真实长度 + 留白，
  改一句台词重跑，片长自动跟着变。

    pwsh scripts/render-video-narrated.ps1
    pwsh scripts/render-video-narrated.ps1 -Fps 12 -OrbitFrames 36
#>
param(
  [int]$Fps = 12,
  [int]$OrbitFrames = 36,
  [string]$OutFile = "out/thermolens-demo-narrated.mp4"
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$browser = @(
  "C:\Program Files\Google\Chrome\Application\chrome.exe",
  "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
  "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw "找不到 Chrome/Edge，无法逐帧渲染" }
$profileDir = Join-Path $root "out\.browser-profile"
if (-not (Test-Path $profileDir)) { New-Item -ItemType Directory -Force -Path $profileDir | Out-Null }
$ffmpeg  = if (Test-Path "D:\ffmpeg-7.0.2\bin\ffmpeg.exe")  { "D:\ffmpeg-7.0.2\bin\ffmpeg.exe" }  else { "ffmpeg" }
$ffprobe = if (Test-Path "D:\ffmpeg-7.0.2\bin\ffprobe.exe") { "D:\ffmpeg-7.0.2\bin\ffprobe.exe" } else { "ffprobe" }

$framesRoot = Join-Path $root "out\frames-narr"
$clipsRoot  = Join-Path $root "out\clips"
foreach ($d in @($framesRoot, $clipsRoot)) {
  if (Test-Path $d) { Remove-Item $d -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $d | Out-Null
}

function Grab([string]$url, [string]$dir, [int]$idx, [string]$label) {
  $png = Join-Path $dir ("frame_{0:D4}.png" -f $idx)
  & $browser --headless=new --disable-gpu --hide-scrollbars --no-first-run --no-default-browser-check --user-data-dir="$profileDir" --window-size=1280,720 `
    --virtual-time-budget=8000 --screenshot="$png" "$url" 2>$null | Out-Null
  if (-not (Test-Path $png)) { throw "第 $idx 帧没出图（$label）" }
}

function RenderCard([string]$html, [string]$query, [string]$dir) {
  $uri = "file:///" + ((Join-Path $root $html) -replace '\\', '/')
  Grab "$uri$query" $dir 0 "card:$html"
  return 1
}

function RenderOrbit([string]$html, [string]$cap, [int]$count, [double]$fromDeg, [double]$toDeg, [string]$extra, [string]$dir) {
  $uri = "file:///" + ((Join-Path $root $html) -replace '\\', '/')
  $capq = [uri]::EscapeDataString($cap)
  for ($k = 0; $k -lt $count; $k++) {
    $theta = $fromDeg + ($toDeg - $fromDeg) * $k / [Math]::Max(1, $count - 1)
    $url = "{0}?ui=0&theta={1:N1}&phi=60&ex=1&r=1.3&cap={2}{3}" -f $uri, $theta, $capq, $extra
    Grab $url $dir $k "orbit $([int]$theta)deg"
    Write-Progress -Activity "逐帧渲染" -Status "$html · $([int]$theta)°"
  }
  return $count
}

function AudioDur([string]$wav) {
  $d = & $ffprobe -v error -show_entries format=duration -of csv=p=0 $wav
  return [double]$d
}

# ---- 先确保两份报告与自检文本是新的（同一套代码、同一套参数） ----
& npx tsx src/cli.ts report "examples/03-real-board" --scenario "examples/02-trace-current/scenario.json" --grid 0.1 --out out/trace-report.html 2>&1 | Select-Object -Last 1
& npx tsx src/cli.ts report "examples/03-real-board" --scenario "examples/03-real-board/scenario.json" --grid 0.2 --out out/thermolens-report.html 2>&1 | Select-Object -Last 1
$checkText = (& npx tsx src/cli.ts check "examples/03-real-board" --scenario "examples/02-trace-current/scenario.json" --grid 0.2 2>&1) -join "`n"
$checkQ = "?text=" + [uri]::EscapeDataString($checkText)

# ---- 分镜表：每段 = 画面 + 旁白 + 留白 ----
$segs = @(
  @{ kind = 'card';  html = 'scripts/cards/title.html';    q = '';       audio = 'seg1'; tail = 1.2 },
  @{ kind = 'orbit'; html = 'out/trace-report.html';       cap = '同一块板 · VCC/GND 各 3A · 0.1mm 网格 · 峰值 200.6℃'; frames = $OrbitFrames; from = 20;  to = 260; extra = '&mode=overlay&opa=0.6'; audio = 'seg2'; tail = 0.8 },
  @{ kind = 'orbit'; html = 'out/trace-report.html';       cap = '打开铺铜底图：热是顺着铜走的';           frames = [int]($OrbitFrames / 2); from = 260; to = 330; extra = '&mode=solid&copper=1'; audio = 'seg3'; tail = 0.8 },
  @{ kind = 'orbit'; html = 'out/thermolens-report.html';  cap = '换一份工况 · 两颗 0603 共 0.18W · 峰值 98.9℃'; frames = $OrbitFrames; from = 20; to = 260; extra = '&mode=ct';   audio = 'seg4'; tail = 0.8 },
  @{ kind = 'card';  html = 'scripts/cards/check.html';    q = $checkQ;   audio = 'seg5'; tail = 1.0 },
  @{ kind = 'card';  html = 'scripts/cards/end.html';      q = '';        audio = 'seg6'; tail = 1.6 }
)

$clipList = @()
$audioInputs = @()
$audioFilter = @()
$total = 0.0
$i = 0
foreach ($s in $segs) {
  $i++
  $dir = Join-Path $framesRoot ("s{0}" -f $i)
  New-Item -ItemType Directory -Force -Path $dir | Out-Null

  if ($s.kind -eq 'card') { $n = RenderCard $s.html $s.q $dir }
  else { $n = RenderOrbit $s.html $s.cap $s.frames $s.from $s.to $s.extra $dir }

  $wav = Join-Path $root ("out\vo\{0}.wav" -f $s.audio)
  if (-not (Test-Path $wav)) { throw "缺旁白 $($s.audio).wav" }
  $dur = (AudioDur $wav) + $s.tail
  $total += $dur

  $clip = Join-Path $clipsRoot ("s{0}.mp4" -f $i)
  if ($s.kind -eq 'card') {
    & $ffmpeg -y -loop 1 -framerate $Fps -t ('{0:N3}' -f $dur) -i (Join-Path $dir "frame_0000.png") `
      -r $Fps -vf "format=yuv420p" -c:v libx264 -crf 20 -preset medium $clip 2>&1 | Select-Object -Last 1
  } else {
    $inRate = '{0:N4}' -f ($n / $dur)
    & $ffmpeg -y -framerate $inRate -i (Join-Path $dir "frame_%04d.png") -t ('{0:N3}' -f $dur) `
      -r $Fps -vf "format=yuv420p" -c:v libx264 -crf 20 -preset medium $clip 2>&1 | Select-Object -Last 1
  }
  if (-not (Test-Path $clip)) { throw "第 $i 段没出视频（$($s.html)）" }
  $clipList += "file '$($clip -replace '\\', '/')'"

  # 旁白 + 留白（anullsrc）交替，最后 concat 成整条音轨
  $sil = Join-Path $dir "sil.wav"
  & $ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo" -t ('{0:N3}' -f $s.tail) $sil 2>&1 | Out-Null
  $audioInputs += $wav
  $audioInputs += $sil
  "{0}  {1,6:N2}s  {2}" -f $s.audio, $dur, $s.html
  Write-Progress -Activity "分段" -Status "第 $i 段 $($s.html)"
}

$listFile = Join-Path $clipsRoot "list.txt"
Set-Content -LiteralPath $listFile -Value $clipList -Encoding utf8
$mute = Join-Path $clipsRoot "video-mute.mp4"
& $ffmpeg -y -f concat -safe 0 -i $listFile -c copy $mute 2>&1 | Select-Object -Last 1

# 音轨：12 路输入（6 段旁白 + 6 段留白）
$ffargs = @('-y')
foreach ($a in $audioInputs) { $ffargs += @('-i', $a) }
$fc = @()
for ($k = 0; $k -lt $audioInputs.Count; $k++) { $fc += "[$k`:a]aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo[a$k]" }
$chains = ($fc -join ';')
$join = (0..($audioInputs.Count - 1) | ForEach-Object { "[a$_]" }) -join ''
$filter = "$chains;$join" + "concat=n=$($audioInputs.Count):v=0:a=1[outa]"
$voWav = Join-Path $clipsRoot "vo-full.wav"
$ffargs += @('-filter_complex', $filter, '-map', '[outa]', $voWav)
& $ffmpeg @ffargs 2>&1 | Select-Object -Last 1

$outPath = Join-Path $root $OutFile
$vf = "fade=t=in:st=0:d=0.4,fade=t=out:st=$([math]::Round($total - 0.8, 2)):d=0.8,format=yuv420p"
& $ffmpeg -y -i $mute -i $voWav -vf $vf -c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p `
  -c:a aac -b:a 160k -movflags +faststart -shortest $outPath 2>&1 | Select-Object -Last 1

if (-not (Test-Path $outPath)) { throw "ffmpeg 没有产出文件" }
$mb = (Get-Item $outPath).Length / 1MB
"已写出 $OutFile（{0:N1} MB，{1:N1}s，{2} 段旁白）" -f $mb, $total, $segs.Count
