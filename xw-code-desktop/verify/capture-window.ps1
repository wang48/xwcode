param(
  [Parameter(Mandatory = $true)][string]$OutPath,
  [string]$Title = 'XW Code',
  [int]$ProcessId,
  [switch]$RequireContent,
  [int]$WaitSeconds = 30,
  # Only prove that the real Windows top-level window exists; do not capture pixels.
  # (A locked/disconnected interactive desktop makes CopyFromScreen return black; the
  # content screenshot is taken by Electron's capturePage in that case.)
  [switch]$CheckOnly
)

# Capture the real desktop window (including the Windows frame) for verification.
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DshWin32Capture {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@

[DshWin32Capture]::SetProcessDPIAware() | Out-Null

$deadline = (Get-Date).AddSeconds($WaitSeconds)
$hwnd = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  # NOTE: [NullString]::Value, not $null — PowerShell marshals $null to "" for the
  # lpClassName string parameter and FindWindow("", title) never matches.
  $hwnd = if ($ProcessId) { (Get-Process -Id $ProcessId -ErrorAction Stop).MainWindowHandle }
    else { [DshWin32Capture]::FindWindow([NullString]::Value, $Title) }
  if ($hwnd -ne [IntPtr]::Zero -and [DshWin32Capture]::IsWindowVisible($hwnd)) { break }
  Start-Sleep -Milliseconds 300
}
if ($hwnd -eq [IntPtr]::Zero) {
  Write-Error "window '$Title' not found within ${WaitSeconds}s"
  exit 2
}

[DshWin32Capture]::ShowWindow($hwnd, 9) | Out-Null
[DshWin32Capture]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 1200

$rect = New-Object 'DshWin32Capture+RECT'
[DshWin32Capture]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
if ($width -le 0 -or $height -le 0) {
  Write-Error "invalid window rect ${width}x${height}"
  exit 3
}

if ($CheckOnly) {
  Write-Output ("window found: hwnd={0} title='{1}' rect={2}x{3} visible={4}" -f $hwnd, $Title, $width, $height, [DshWin32Capture]::IsWindowVisible($hwnd))
  exit 0
}

$bitmap = New-Object System.Drawing.Bitmap $width, $height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
if ($ProcessId) {
  # PW_RENDERFULLCONTENT captures the compositor output for this window, including
  # Electron's native child views, without reading pixels from other windows.
  $dc = $graphics.GetHdc()
  try {
    if (-not [DshWin32Capture]::PrintWindow($hwnd, $dc, 2)) { throw 'PrintWindow failed' }
  } finally { $graphics.ReleaseHdc($dc) }
} else {
  $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bitmap.Size)
}

$dir = Split-Path -Parent $OutPath
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
$bitmap.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
if ($RequireContent) {
  # Exclude the caption and frame. An all-black client can still have native
  # window controls, so inspect the body of the captured window.
  $colors = [System.Collections.Generic.HashSet[int]]::new()
  for ($row = [int]($height * 0.18); $row -lt $height - 16; $row += 6) {
    for ($column = 16; $column -lt $width - 16; $column += 6) {
      [void]$colors.Add($bitmap.GetPixel($column, $row).ToArgb())
    }
  }
  if ($colors.Count -lt 20) { throw "Captured client area is blank ($($colors.Count) distinct colors)" }
}
$bitmap.Dispose()

Write-Output ("captured hwnd={0} rect={1}x{2} -> {3}" -f $hwnd, $width, $height, $OutPath)
