<#
.SYNOPSIS
  Records a screen region to MP4 with ffmpeg. Deliberately small.

.DESCRIPTION
  The recording half of the demo workflow. The NAVIGATION half is driven
  separately by browser automation, which is what makes a take repeatable: the
  same clicks in the same order every time, while this records.

  This is not a video production platform and should not grow into one. It
  starts ffmpeg, waits, and stops. Editing, titles and voiceover happen in
  whatever editor you already use.

.PARAMETER Seconds
  Capture duration. The storyboards target 100-150s; add ~5s of handle at each
  end and trim in post.

.PARAMETER Out
  Output path. Defaults into the demo-assets directory, timestamped.

.PARAMETER Window
  Optional window title substring, e.g. "Google Chrome". Omitted, records the
  whole desktop, which is usually what you want for a maximised browser and
  avoids ffmpeg's window-capture quirks with hardware-accelerated content.

.PARAMETER CountdownSeconds
  Delay before capture starts, so you can focus the browser. Default 5.

.EXAMPLE
  .\record-demo.ps1 -Seconds 110 -Out flagship-take-01.mp4

.NOTES
  Silent by design. ffmpeg CAN capture audio via dshow, but narration recorded
  over a live screen capture is nearly always worse than narration recorded
  separately against the cut. Record the picture here, the voice later.
#>
[CmdletBinding()]
param(
  [int]    $Seconds = 120,
  [string] $Out,
  [string] $Window,
  [int]    $CountdownSeconds = 5,
  [int]    $Framerate = 30
)

$ErrorActionPreference = 'Stop'

$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ffmpeg) {
  $winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
  $ffmpeg = Get-ChildItem -Path $winget -Filter ffmpeg.exe -Recurse -ErrorAction SilentlyContinue |
            Select-Object -First 1
  if (-not $ffmpeg) { throw "ffmpeg not found. Install it or put it on PATH." }
}
$ffmpegPath = $ffmpeg.Source ?? $ffmpeg.FullName

if (-not $Out) {
  $dir = Join-Path $env:USERPROFILE 'Documents\tesseract-demo-assets'
  $dir = Join-Path $dir (Get-Date -Format 'yyyy-MM-dd')
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $Out = Join-Path $dir ("take-{0}.mp4" -f (Get-Date -Format 'HHmmss'))
} elseif (-not [System.IO.Path]::IsPathRooted($Out)) {
  $dir = Join-Path $env:USERPROFILE 'Documents\tesseract-demo-assets'
  $dir = Join-Path $dir (Get-Date -Format 'yyyy-MM-dd')
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $Out = Join-Path $dir $Out
}

$input = if ($Window) { "title=$Window" } else { 'desktop' }

Write-Host ""
Write-Host "  Recording : $input"
Write-Host "  Duration  : ${Seconds}s at ${Framerate}fps"
Write-Host "  Output    : $Out"
Write-Host ""

for ($i = $CountdownSeconds; $i -gt 0; $i--) {
  Write-Host "`r  Starting in $i... " -NoNewline
  Start-Sleep -Seconds 1
}
Write-Host "`r  RECORDING          "

# -draw_mouse 1 keeps the cursor, which the storyboards rely on.
# yuv420p so the file plays in editors and browsers rather than only in VLC.
& $ffmpegPath -hide_banner -loglevel error `
  -f gdigrab -framerate $Framerate -draw_mouse 1 -t $Seconds -i $input `
  -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p `
  -movflags +faststart `
  "$Out"

if (-not (Test-Path $Out)) { throw "ffmpeg produced no file." }

$size = (Get-Item $Out).Length
Write-Host ""
Write-Host ("  Done. {0:N1} MB -> {1}" -f ($size / 1MB), $Out)
Write-Host ""
Write-Host "  Verify before trusting it:"
Write-Host "    ffprobe -v error -show_entries format=duration -of csv=p=0 `"$Out`""
Write-Host ""
