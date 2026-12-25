<#
  演示视频：逐帧渲染 3D 报告 + 片头/自检/片尾卡，再用 ffmpeg 拼成 MP4。

  为什么这么做：片子里的每一帧，都是同一份 HTML 在**确定参数**下渲染的
  （theta / phi / ex / 铜层开关全在 URL 里），自检那张卡贴的是 `thermolens check`
  的真实 stdout。改一条参数就能重出一版 —— 和求解结果一样可复现，不是录屏。

    pwsh scripts/render-video.ps1
    pwsh scripts/render-video.ps1 -Fps 12 -OrbitFrames 36
#>
param(
  [int]$Fps = 12,
  [int]$OrbitFrames = 36,
  [string]$OutFile = "out/thermolens-demo.mp4"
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
$ffmpeg = if (Test-Path "D:\ffmpeg-7.0.2\bin\ffmpeg.exe") { "D:\ffmpeg-7.0.2\bin\ffmpeg.exe" } else { "ffmpeg" }

$tmp = Join-Path $root "out\frames"
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$script:index = 0

function Grab([string]$url, [string]$label) {
  $png = Join-Path $tmp ("frame_{0:D4}.png" -f $script:index)
  & $browser --headless=new --disable-gpu --hide-scrollbars --no-first-run --no-default-browser-check --user-data-dir="$profileDir" --window-size=1280,720 `
    --virtual-time-budget=8000 --screenshot="$png" "$url" 2>$null | Out-Null
  if (-not (Test-Path $png)) { throw "第 $($script:index) 帧没出图（$label）" }
  $script:index++
  Write-Progress -Activity "逐帧渲染" -Status "$($script:index) 帧 · $label"
  return $png
}

function Card([string]$html, [string]$query, [int]$count) {
  $uri = "file:///" + ((Join-Path $root $html) -replace '\\', '/')
  $png = Grab "$uri$query" "card:$html"
  for ($k = 1; $k -lt $count; $k++) {
    Copy-Item $png (Join-Path $tmp ("frame_{0:D4}.png" -f $script:index))
    $script:index++
  }
}

function Orbit([string]$html, [string]$cap, [int]$count, [double]$fromDeg, [double]$toDeg, [string]$extra = "") {
  $uri = "file:///" + ((Join-Path $root $html) -replace '\\', '/')
  $capq = [uri]::EscapeDataString($cap)
  for ($k = 0; $k -lt $count; $k++) {
    $theta = $fromDeg + ($toDeg - $fromDeg) * $k / [Math]::Max(1, $count - 1)
    $url = "{0}?ui=0&theta={1:N1}&phi=62&ex=1&r=1.3&cap={2}{3}" -f $uri, $theta, $capq, $extra
    Grab $url "orbit $([int]$theta)°" | Out-Null
  }
}

# 先确保两份报告是新的（同一套代码、同一套参数）
& npx tsx src/cli.ts report "examples/03-real-board" --scenario "examples/02-trace-current/scenario.json" --grid 0.1 --out out/trace-report.html 2>&1 | Select-Object -Last 1
& npx tsx src/cli.ts report "examples/03-real-board" --scenario "examples/03-real-board/scenario.json" --grid 0.2 --out out/thermolens-report.html 2>&1 | Select-Object -Last 1

# 自检那张卡：贴真实 stdout
$checkText = (& npx tsx src/cli.ts check "examples/03-real-board" --scenario "examples/02-trace-current/scenario.json" --grid 0.2 2>&1) -join "`n"
$checkQ = "?text=" + [uri]::EscapeDataString($checkText)

Card "scripts/cards/title.html" "" ([int]($Fps * 5 / 2))                                # 2.5s 片头
Orbit "out/trace-report.html" "同一块板 · VCC/GND 各 3A · 峰值 200.6℃" $OrbitFrames 20 260
Orbit "out/trace-report.html" "打开铺铜底图：热是顺着铜走的" ([int]($OrbitFrames / 2)) 260 330 "&copper=1"
Orbit "out/thermolens-report.html" "换一份工况 · 两颗 0603 发热 0.18W · 峰值 98.9℃" $OrbitFrames 20 260
Card "scripts/cards/check.html" $checkQ ($Fps * 4)                                      # 4s 自检
Card "scripts/cards/end.html" "" ([int]($Fps * 5 / 2))                                  # 2.5s 片尾

$total = $script:index
$outPath = Join-Path $root $OutFile
$dur = $total / $Fps
$vf = "fade=t=in:st=0:d=0.4,fade=t=out:st=$([math]::Round($dur - 0.6, 2)):d=0.6,format=yuv420p"
& $ffmpeg -y -framerate $Fps -i (Join-Path $tmp "frame_%04d.png") -vf $vf -c:v libx264 -crf 20 -preset slow -movflags +faststart $outPath 2>&1 | Select-Object -Last 2

if (Test-Path $outPath) {
  $mb = (Get-Item $outPath).Length / 1MB
  "已写出 $OutFile（{0:N1} MB，{1} 帧 @ {2}fps，{3:N1}s）" -f $mb, $total, $Fps, $dur
} else {
  throw "ffmpeg 没有产出文件"
}
