param(
    [int]$ProcessId = 0,
    [string]$AfterfxPath,
    [Parameter(Mandatory=$true)][string]$AttemptPath
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing,System.Runtime.WindowsRuntime
Add-Type -ReferencedAssemblies System.Drawing @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text;

public static class AeStartupWindow {
    public sealed class Snapshot : IDisposable {
        public IntPtr Window, Surface;
        public Rectangle Bounds;
        public Bitmap Bitmap;
        public void Dispose() { Bitmap.Dispose(); }
    }
    [StructLayout(LayoutKind.Sequential)] public struct NativeRect { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct PointInt { public int X, Y; }
    public delegate bool Enumerate(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] public static extern bool EnumWindows(Enumerate callback, IntPtr data);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out NativeRect rect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out NativeRect rect);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref PointInt point);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint message, IntPtr flags, IntPtr param);
    const string SurfaceClass = "DroverLord - Window Class";

    static bool Belongs(IntPtr h, uint pid) {
        uint owner;
        return h != IntPtr.Zero && GetWindowThreadProcessId(h, out owner) != 0 && owner == pid;
    }
    static string ClassName(IntPtr h) {
        var text = new StringBuilder(128);
        GetClassName(h, text, text.Capacity);
        return text.ToString();
    }
    static Rectangle Bounds(IntPtr h) {
        NativeRect r;
        return GetWindowRect(h, out r) ? Rectangle.FromLTRB(r.L, r.T, r.R, r.B) : Rectangle.Empty;
    }
    public static IntPtr[] Find(uint pid) {
        var windows = new List<IntPtr>();
        EnumWindows((h, _) => {
            if (Belongs(h,pid) && IsWindowVisible(h) && IsWindowEnabled(h) && ClassName(h) == "#32770" &&
                Belongs(FindWindowEx(h,IntPtr.Zero,SurfaceClass,null),pid)) {
                var r = Bounds(h);
                if (r.Width >= 300 && r.Width <= 1500 && r.Height >= 170 && r.Height <= 900) windows.Add(h);
            }
            return true;
        },IntPtr.Zero);
        return windows.ToArray();
    }
    public static bool StillVisible(IntPtr h, uint pid) {
        return Belongs(h,pid) && IsWindowVisible(h);
    }
    public static Snapshot Capture(IntPtr h, uint pid) {
        var surface = FindWindowEx(h, IntPtr.Zero, SurfaceClass, null);
        var r = Bounds(h);
        if (!Belongs(h,pid) || !Belongs(surface,pid) || r.Width < 300 || r.Width > 1500 || r.Height < 170 || r.Height > 900) return null;
        var bmp = new Bitmap(r.Width,r.Height);
        using (var g = Graphics.FromImage(bmp)) {
            var dc = g.GetHdc();
            bool ok;
            try { ok = PrintWindow(h,dc,2); } finally { g.ReleaseHdc(dc); }
            if (!ok) { bmp.Dispose(); return null; }
        }
        return new Snapshot { Window=h, Surface=surface, Bounds=r, Bitmap=bmp };
    }
    public static Bitmap Scale(Bitmap original, int scale) {
        var bmp = new Bitmap(original.Width*scale, original.Height*scale);
        using(var g=Graphics.FromImage(bmp)) {
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            g.DrawImage(original,0,0,bmp.Width,bmp.Height);
        }
        return bmp;
    }
    // Simplified-Chinese Continue label, sampled from Adobe's repair dialog at 100 percent DPI.
    static readonly string[] ContinueMask = {
        "001100001100001100011000","001101101100001101111110","011001111111011000011000",
        "110111111110110111111111","111101101100111100000011","001101111111001100111100",
        "011001101100011001111100","111111111110111110111100","000001111111000011111111",
        "001111101100001110011000","111001101100111000110110","000001111111000011100011"
    };
    public static Rectangle ChineseContinue(Bitmap bitmap, int footerY, double dpi) {
        int left=(int)(bitmap.Width*.76), right=(int)(bitmap.Width*.97);
        int top=Math.Max(0,footerY-(int)(18*dpi)), bottom=Math.Min(bitmap.Height,footerY+(int)(18*dpi));
        var light=new bool[bottom-top,right-left];
        for (int y=top; y<bottom; y++) for (int x=left; x<right; x++) {
            var color=bitmap.GetPixel(x,y);
            light[y-top,x-left]=(color.R+color.G+color.B)/3>150;
        }
        var matches=new List<Rectangle>();
        for (int w=Math.Max(16,(int)Math.Round(24*dpi)-2); w<=Math.Round(24*dpi)+2; w++) {
            int h=(int)Math.Round(w/2.0);
            for(int y=0;y+h<=bottom-top;y++) for(int x=0;x+w<=right-left;x++) {
                int errors=0;
                for(int j=0;j<12 && errors<=30;j++) for(int i=0;i<24;i++) {
                    if(light[y+(int)((j+.5)*h/12),x+(int)((i+.5)*w/24)]!=(ContinueMask[j][i]=='1')) errors++;
                }
                if(errors<=30) matches.Add(new Rectangle(left+x,top+y,w,h));
            }
        }
        if(matches.Count==0) return Rectangle.Empty;
        var result=matches[0];
        foreach(var m in matches) if(Math.Abs(m.X-result.X)>5*dpi || Math.Abs(m.Y-result.Y)>4*dpi) return Rectangle.Empty;
        return result;
    }
    public static bool Dispatch(Snapshot snapshot, uint pid, int x, int y) {
        var h=snapshot.Window;
        var surface=snapshot.Surface;
        if(!Belongs(h,pid) || !Belongs(surface,pid) || GetAncestor(surface,2)!=h ||
           !IsWindowVisible(h) || !IsWindowEnabled(h) || ClassName(h)!="#32770" ||
           ClassName(surface)!=SurfaceClass || Bounds(h)!=snapshot.Bounds) return false;
        var point=new PointInt { X=snapshot.Bounds.X+x, Y=snapshot.Bounds.Y+y };
        NativeRect client;
        if(!ScreenToClient(surface,ref point) || !GetClientRect(surface,out client) ||
           point.X<0 || point.Y<0 || point.X>=client.R || point.Y>=client.B) return false;
        IntPtr coordinates=new IntPtr(point.X|(point.Y<<16));
        return PostMessage(surface,0x0201,new IntPtr(1),coordinates) &&
               PostMessage(surface,0x0202,IntPtr.Zero,coordinates);
    }
}
'@
[void][AeStartupWindow]::SetProcessDPIAware()

function Reply($value) { [Console]::WriteLine(($value | ConvertTo-Json -Compress -Depth 5)) }
function Compact([string]$value) { ([regex]::Replace($value,'[\s&]','')).ToLowerInvariant() }
function Await-WinRT($operation,[Type]$type) {
    $task=$script:asTask.MakeGenericMethod($type).Invoke($null,@($operation))
    $task.GetAwaiter().GetResult()
}
function Read-DialogText($snapshot) {
    $scale=if($snapshot.Bitmap.Width*2 -le [Windows.Media.Ocr.OcrEngine]::MaxImageDimension){2}else{1}
    $bmp=[AeStartupWindow]::Scale($snapshot.Bitmap,$scale)
    $stream=New-Object IO.MemoryStream
    try {
        $bmp.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
        $stream.Position=0
        $random=[IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($stream)
        try {
            $decoder=Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($random)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $pixels=Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            try {
                foreach($lang in $script:langs){
                    $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
                    $ocr=Await-WinRT ($engine.RecognizeAsync($pixels)) ([Windows.Media.Ocr.OcrResult])
                    [pscustomobject]@{lang=$lang.LanguageTag;lines=$ocr.Lines;scale=$scale}
                }
            } finally { $pixels.Dispose() }
        } finally { $random.Dispose() }
    } finally { $bmp.Dispose();$stream.Dispose() }
}

$currentSession=(Get-Process -Id $PID).SessionId
$hosts=@(Get-Process -Name AfterFX -ErrorAction SilentlyContinue | Where-Object {
    $_.SessionId -eq $currentSession -and $_.Path -and [IO.Path]::GetFileName($_.Path) -ieq 'AfterFX.exe' -and
    (!$AfterfxPath -or $_.Path -ieq $AfterfxPath) -and (!$ProcessId -or $_.Id -eq $ProcessId)
})
if($hosts.Count -ne 1){Reply @{state=$(if($hosts.Count){'ambiguous_host'}else{'host_not_found'});processIds=@($hosts.Id)};return}
$target=$hosts[0]
$handleList=@([AeStartupWindow]::Find($target.Id))
if(Test-Path -LiteralPath $AttemptPath){
    $attempt=Get-Content -Raw -LiteralPath $AttemptPath -Encoding UTF8 | ConvertFrom-Json
    if($attempt.processId -ne $target.Id -or $attempt.startedTicks -ne $target.StartTime.ToUniversalTime().Ticks.ToString()){
        Reply @{state='attempt_host_changed';attempt=$attempt};return
    }
    $visible=[AeStartupWindow]::StillVisible([IntPtr]::new([long]$attempt.window),$target.Id)
    Reply @{state=$(if($visible){'dispatched_waiting'}else{'continued'});attempt=$attempt;clickedThisCall=$false}
    return
}
if(!$handleList.Count){Reply @{state='not_present';processId=$target.Id};return}

$null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1
} | Select-Object -First 1
$langs=@([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Where-Object {$_.LanguageTag -match '^(zh-Hans|en-)'} |
    Group-Object {if($_.LanguageTag -like 'zh-*'){'zh'}else{'en'}} | ForEach-Object {$_.Group[0]})
if(!$langs.Count){throw 'English or Simplified-Chinese Windows OCR is required for this Adobe dialog'}

$labels=@{
    zhCrash=[regex]::Unescape('\u5d29\u6e83\u4fee\u590d\u9009\u9879')
    zhStartup=[regex]::Unescape('\u542f\u52a8\u4fee\u590d\u9009\u9879')
    zhSafe=[regex]::Unescape('\u4ee5\u5b89\u5168\u6a21\u5f0f\u542f\u52a8')
    zhReset=[regex]::Unescape('\u91cd\u7f6e\u9996\u9009\u9879')
    zhManage=[regex]::Unescape('\u7ba1\u7406')
    zhTools=[regex]::Unescape('\u5de5\u5177')
}
$identified=New-Object Collections.Generic.List[object]
$snapshots=New-Object Collections.Generic.List[object]
try {
    foreach($handle in $handleList){
        $view=[AeStartupWindow]::Capture($handle,$target.Id)
        if(!$view){continue}
        $snapshots.Add($view)
        foreach($read in @(Read-DialogText $view)){
            $zh=$read.lang -like 'zh-*'
            $crash=if($zh){$labels.zhCrash}else{'crashrepairoptions'}
            $startup=if($zh){$labels.zhStartup}else{'startuprepairoptions'}
            $title=@($read.lines | Where-Object {
                (Compact $_.Text) -in @($crash,$startup) -and
                $_.Words[0].BoundingRect.Y -lt $view.Bitmap.Height*$read.scale*.40
            })
            if($title.Count -ne 1){continue}
            $footer=@($read.lines | Where-Object {$_.Words[0].BoundingRect.Y -gt $view.Bitmap.Height*$read.scale*.65})
            $text=Compact (($footer | ForEach-Object {$_.Text}) -join ' ')
            if($zh){
                if(!$text.Contains($labels.zhSafe) -or !$text.Contains($labels.zhReset) -or
                   !$text.Contains($labels.zhManage) -or !$text.Contains($labels.zhTools)){continue}
                $line=@($footer | Where-Object {(Compact $_.Text).Contains($labels.zhSafe)})[0]
                $at=($line.Words | Select-Object -First 1).BoundingRect
                $heading=($title[0].Words | Select-Object -First 1).BoundingRect
                $dpi=[double]$heading.Height / [int]$read.scale / 17.5
                if($dpi -lt .6 -or $dpi -gt 3){continue}
                $button=[AeStartupWindow]::ChineseContinue($view.Bitmap,[int](($at.Y+$at.Height/2)/$read.scale),$dpi)
                if($button.IsEmpty){continue}
                $x=[int]($button.X+$button.Width/2);$y=[int]($button.Y+$button.Height/2)
            } else {
                if(!$text.Contains('startinsafemode') -or !$text.Contains('resetpreferences') -or $text -notmatch 'manage(?:plugins|effects)'){continue}
                $buttons=@($footer | ForEach-Object {$_.Words} | Where-Object {(Compact $_.Text) -eq 'continue'})
                if($buttons.Count -ne 1){continue}
                $r=$buttons[0].BoundingRect
                $x=[int](($r.X+$r.Width/2)/$read.scale);$y=[int](($r.Y+$r.Height/2)/$read.scale)
                if($x -lt $view.Bitmap.Width*.74){continue}
            }
            $identified.Add([pscustomobject]@{view=$view;x=$x;y=$y;kind=$(if((Compact $title[0].Text) -eq $crash){'crash_repair'}else{'startup_repair'});lang=$read.lang})
        }
    }
    if($identified.Count -ne 1){Reply @{state='unrecognized_dialog';processId=$target.Id;windowCount=$handleList.Count;matchingDialogs=$identified.Count};return}
    $match=$identified[0]
    $current=Get-Process -Id $target.Id -ErrorAction SilentlyContinue
    if(!$current -or $current.StartTime -ne $target.StartTime -or $current.Path -ine $target.Path){throw 'AE process changed before dispatch'}
    $attempt=@{processId=$target.Id;startedTicks=$target.StartTime.ToUniversalTime().Ticks.ToString();window=$match.view.Window.ToInt64().ToString();dialog=$match.kind;language=$match.lang;action='Continue';recordedUtc=[DateTime]::UtcNow.ToString('o')}
    $bytes=[Text.Encoding]::UTF8.GetBytes(($attempt|ConvertTo-Json -Compress))
    $stamp=[IO.File]::Open($AttemptPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    try { $stamp.Write($bytes,0,$bytes.Length);$stamp.Flush($true) } finally {$stamp.Dispose()}
    if(![AeStartupWindow]::Dispatch($match.view,$target.Id,$match.x,$match.y)){
        Reply @{state='dispatch_unknown';attempt=$attempt;clickedThisCall=$false};return
    }
    for($i=0;$i -lt 12;$i++){
        if(![AeStartupWindow]::StillVisible($match.view.Window,$target.Id)){
            Reply @{state='continued';attempt=$attempt;clickedThisCall=$true};return
        }
        Start-Sleep -Milliseconds 100
    }
    Reply @{state='dispatched_waiting';attempt=$attempt;clickedThisCall=$true}
} finally {
    foreach($view in $snapshots){$view.Dispose()}
}
