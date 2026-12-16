$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$bmp=[System.Drawing.Bitmap]::new(256,256)
$g=[System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode='AntiAlias'
$brush=[System.Drawing.Drawing2D.LinearGradientBrush]::new([System.Drawing.Rectangle]::new(0,0,256,256),[System.Drawing.Color]::FromArgb(113,247,207),[System.Drawing.Color]::FromArgb(30,200,187),60.0)
$p=[System.Drawing.Drawing2D.GraphicsPath]::new()
$p.AddArc(6,6,110,110,180,90)
$p.AddArc(140,6,110,110,270,90)
$p.AddArc(140,140,110,110,0,90)
$p.AddArc(6,140,110,110,90,90)
$p.CloseFigure()
$g.FillPath($brush,$p)
$ink=[System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(12,25,34))
function Draw-MomentShape($coords){
  $points=for($i=0;$i -lt $coords.Length;$i+=2){[System.Drawing.Point]::new($coords[$i],$coords[$i+1])}
  $g.FillPolygon($ink,[System.Drawing.Point[]]$points)
}
Draw-MomentShape @(50,191,50,65,78,65,121,123,99,151,80,125,80,191)
Draw-MomentShape @(95,191,187,65,207,65,207,191,176,191,176,131,132,191)
$bmp.Save("$PSScriptRoot/icon.png",[System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
$b=[IO.File]::ReadAllBytes("$PSScriptRoot/icon.png")
$w=[IO.BinaryWriter]::new([IO.File]::Create("$PSScriptRoot/icon.ico"))
$w.Write([byte[]](0,0,1,0,1,0,0,0,0,0,1,0,32,0))
$w.Write([int]$b.Length)
$w.Write([int]22)
$w.Write($b)
$w.Dispose()
