# Draws the icon and puts it on a copy of node.exe, marked as a windowed (no console) program.
param([string]$Exe, [string]$Ico)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$sizes = 16, 32, 48, 256
$pngs = foreach ($s in $sizes) {
  $b = New-Object Drawing.Bitmap $s, $s
  $g = [Drawing.Graphics]::FromImage($b); $g.SmoothingMode = 'AntiAlias'; $g.ScaleTransform($s / 64, $s / 64)
  $p = New-Object Drawing.Drawing2D.GraphicsPath
  $p.AddArc(2, 2, 24, 24, 180, 90); $p.AddArc(38, 2, 24, 24, 270, 90); $p.AddArc(38, 38, 24, 24, 0, 90); $p.AddArc(2, 38, 24, 24, 90, 90); $p.CloseFigure()
  $g.FillPath((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(20, 25, 23))), $p)
  $pen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(95, 208, 173)), 5
  $e = New-Object Drawing.Drawing2D.GraphicsPath
  $e.AddBezier(9, 32, 20, 14, 44, 14, 55, 32); $e.AddBezier(55, 32, 44, 50, 20, 50, 9, 32); $e.CloseFigure()
  $pen.LineJoin = 'Round'; $g.DrawPath($pen, $e)
  $g.FillEllipse((New-Object Drawing.SolidBrush $pen.Color), 24, 24, 16, 16)
  $m = New-Object IO.MemoryStream; $b.Save($m, [Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose()
  , $m.ToArray()
}
# Same directory layout in an .ico file (offsets) and in an .exe (resource numbers).
function New-IconDir([bool]$ForExe) {
  $m = New-Object IO.MemoryStream; $w = New-Object IO.BinaryWriter $m
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count); $off = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $d = [byte]($sizes[$i] % 256); $w.Write($d); $w.Write($d); $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$pngs[$i].Length)
    if ($ForExe) { $w.Write([uint16](900 + $i)) } else { $w.Write([uint32]$off); $off += $pngs[$i].Length }
  }
  , $m.ToArray()
}
$out = [IO.File]::Create($Ico); $h = New-IconDir $false; $out.Write($h, 0, $h.Length); foreach ($x in $pngs) { $out.Write($x, 0, $x.Length) }; $out.Close()

Add-Type @'
using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class Res {
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string f, bool del);
  [DllImport("kernel32", SetLastError=true)] static extern bool UpdateResource(IntPtr h, IntPtr type, IntPtr name, ushort lang, byte[] d, uint n);
  [DllImport("kernel32", SetLastError=true)] static extern bool EndUpdateResource(IntPtr h, bool discard);
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string f, IntPtr z, uint flags);
  [DllImport("kernel32")] static extern bool FreeLibrary(IntPtr h);
  delegate bool NameCb(IntPtr m, IntPtr t, IntPtr n, IntPtr p); delegate bool LangCb(IntPtr m, IntPtr t, IntPtr n, ushort l, IntPtr p);
  [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool EnumResourceNames(IntPtr m, IntPtr t, NameCb c, IntPtr p);
  [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool EnumResourceLanguages(IntPtr m, IntPtr t, IntPtr n, LangCb c, IntPtr p);
  static void Ok(bool b) { if (!b) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  public static int SetIcon(string exe, byte[] dir, byte[][] imgs) {
    var old = new List<Tuple<IntPtr, ushort>>(); var m = LoadLibraryEx(exe, IntPtr.Zero, 2);
    EnumResourceNames(m, (IntPtr)14, (a, t, n, p) => { if (((long)n >> 16) == 0) EnumResourceLanguages(a, t, n, (b, t2, n2, l, q) => { old.Add(Tuple.Create(n2, l)); return true; }, IntPtr.Zero); return true; }, IntPtr.Zero);
    FreeLibrary(m);
    var h = BeginUpdateResource(exe, false); Ok(h != IntPtr.Zero);
    for (int i = 0; i < imgs.Length; i++) Ok(UpdateResource(h, (IntPtr)3, (IntPtr)(900 + i), 1033, imgs[i], (uint)imgs[i].Length));
    if (old.Count == 0) old.Add(Tuple.Create((IntPtr)1, (ushort)1033));
    foreach (var o in old) Ok(UpdateResource(h, (IntPtr)14, o.Item1, o.Item2, dir, (uint)dir.Length));
    Ok(EndUpdateResource(h, false)); return old.Count;
  }
}
'@
$n = [Res]::SetIcon($Exe, (New-IconDir $true), [byte[][]]$pngs)
$f = [IO.File]::Open($Exe, 'Open', 'ReadWrite'); $r = New-Object IO.BinaryReader $f
$f.Position = 0x3c; $pe = $r.ReadInt32(); $f.Position = $pe + 24 + 68; $was = $r.ReadUInt16()
$f.Position = $pe + 24 + 68; $f.WriteByte(2); $f.WriteByte(0); $f.Close()
"icon groups replaced: $n, subsystem $was -> 2"
