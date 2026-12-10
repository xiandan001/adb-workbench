const { execFile } = require('node:child_process');
const path = require('node:path');

const ps = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function powershell(script, timeout = 25_000) {
  const header = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n";
  return new Promise((resolve, reject) => {
    execFile(ps(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(header + script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout, maxBuffer: 128 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(stdout.trim())); } catch (failure) { reject(failure); }
      }).stdin?.end();
  });
}

const nativeProbe = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Collections.Generic;
using Microsoft.Win32.SafeHandles;

public static class FtdiDriverProbe {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct Signer {
    public uint size;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string catalog;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string signer;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string version;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct InfContext { public IntPtr inf, current; public uint section, line; }
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
  private static extern bool SetupVerifyInfFile(string inf, IntPtr platform, ref Signer signer);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
  private static extern bool SetupGetInfPublishedName(string inf, StringBuilder output, uint capacity, out uint required);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
  private static extern IntPtr SetupOpenInfFile(string name, string cls, uint style, IntPtr errorLine);
  [DllImport("setupapi.dll")]
  private static extern void SetupCloseInfFile(IntPtr inf);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
  private static extern bool SetupFindFirstLine(IntPtr inf, string section, string key, out InfContext context);
  [DllImport("setupapi.dll")]
  private static extern bool SetupFindNextLine(ref InfContext current, out InfContext next);
  [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
  private static extern bool SetupGetStringField(ref InfContext context, uint field, StringBuilder value, uint capacity, out uint required);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern SafeFileHandle CreateFile(string file, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

  public static SafeFileHandle HoldDirectory(string name) {
    // Prevent renaming/replacing a verified directory during the UAC handoff.
    var handle = CreateFile(name, 0, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
    return handle;
  }
  public static SafeFileHandle HoldFile(string name) {
    // Open the node itself before checking for redirects; deny write/delete sharing.
    var handle = CreateFile(name, 0x80000000, 1, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
    if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
    return handle;
  }
  private static string Field(InfContext ctx, uint index) {
    uint required;
    var value = new StringBuilder(512);
    return SetupGetStringField(ref ctx, index, value, (uint)value.Capacity, out required) ? value.ToString() : null;
  }
  private static string Value(IntPtr inf, string key) {
    InfContext ctx;
    return SetupFindFirstLine(inf, "Version", key, out ctx) ? Field(ctx, 1) : null;
  }
  public static string[] Identity(string file, bool stored) {
    var name = Path.GetFileName(file).ToLowerInvariant();
    var bus = name == "ftdibus.inf";
    if (!bus && name != "ftdiport.inf") return null;
    var signature = new Signer { size=(uint)Marshal.SizeOf(typeof(Signer)) };
    if (!SetupVerifyInfFile(file, IntPtr.Zero, ref signature) || !String.Equals(Path.GetFileName(signature.catalog),
        Path.ChangeExtension(name, ".cat"), StringComparison.OrdinalIgnoreCase)) return null;
    // On a newly selected local package, the validated catalog must be that exact sibling.
    if (!stored && !String.Equals(Path.GetFullPath(signature.catalog), Path.ChangeExtension(file, ".cat"), StringComparison.OrdinalIgnoreCase)) return null;
    var inf = SetupOpenInfFile(file, null, 2, IntPtr.Zero);
    if (inf == new IntPtr(-1)) return null;
    try {
      var provider = Value(inf, "Provider");
      var guid = bus ? "{36fc9e60-c465-11cf-8056-444553540000}" : "{4d36e978-e325-11ce-bfc1-08002be10318}";
      if ((!String.Equals(provider, "FTDI", StringComparison.OrdinalIgnoreCase) &&
           !String.Equals(provider, "FTDI Ltd.", StringComparison.OrdinalIgnoreCase)) ||
          !String.Equals(Value(inf, "ClassGUID"), guid, StringComparison.OrdinalIgnoreCase)) return null;
      var published = new StringBuilder(1024);
      uint required;
      if (stored && !SetupGetInfPublishedName(file, published, (uint)published.Capacity, out required)) return null;
      InfContext versionLine;
      var version = SetupFindFirstLine(inf, "Version", "DriverVer", out versionLine) ? Field(versionLine, 2) : null;
      return new [] { name, Path.GetFileName(published.ToString()), version };
    } finally { SetupCloseInfFile(inf); }
  }
  public static bool Matches(string file, string arch, string[] pids) {
    var bus = Path.GetFileName(file).Equals("ftdibus.inf", StringComparison.OrdinalIgnoreCase);
    var inf = SetupOpenInfFile(file, null, 2, IntPtr.Zero);
    if (inf == new IntPtr(-1)) return false;
    try {
      InfContext ctx;
      if (!SetupFindFirstLine(inf, "FtdiHw.NT" + arch, null, out ctx)) return false;
      var models = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      var pattern = bus ? @"^USB\\VID_0403&PID_[0-9A-F]{4}(?:&MI_[0-9A-F]{2})?$" : @"^FTDIBUS\\COMPORT&VID_0403&PID_[0-9A-F]{4}$";
      do {
        var id = Field(ctx, 2);
        if (id == null || !System.Text.RegularExpressions.Regex.IsMatch(id, pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase) || Field(ctx, 3) != null)
          return false;
        models.Add(id);
        if (models.Count > 500) return false;
        InfContext next;
        if (!SetupFindNextLine(ref ctx, out next)) break;
        ctx = next;
      } while (true);
      foreach (var pid in pids) {
        if (bus) {
          var prefix = @"USB\VID_0403&PID_" + pid;
          if (pid == "6010" || pid == "6011") {
            if (!models.Contains(prefix + "&MI_00") || !models.Contains(prefix + "&MI_01")) return false;
          } else if (!models.Contains(prefix) && !models.Contains(prefix + "&MI_00")) return false;
        } else if (!models.Contains(@"FTDIBUS\COMPORT&VID_0403&PID_" + pid)) return false;
      }
      return true;
    } finally { SetupCloseInfFile(inf); }
  }
}
'@
`;

function queryWindowsFtdi({ run = powershell } = {}) {
  return run(String.raw`${nativeProbe}
$repo = Join-Path ([Environment]::SystemDirectory) 'DriverStore\FileRepository'
$packages = @(
  foreach ($directory in [IO.Directory]::EnumerateDirectories($repo)) {
    $name = [IO.Path]::GetFileName($directory)
    if ($name -notmatch '^(ftdibus\.inf|ftdiport\.inf)_') { continue }
    $meta = [FtdiDriverProbe]::Identity((Join-Path $directory $Matches[1]), $true)
    if ($meta) { [ordered]@{ name = $meta[0]; published = $meta[1]; version = $meta[2] } }
  }
)
$wql = "Present = TRUE AND (PNPDeviceID LIKE 'USB%VID_0403&PID_%' OR PNPDeviceID LIKE 'FTDIBUS%VID_0403+PID_%')"
$devices = @(
  Get-CimInstance -ClassName Win32_PnPEntity -Filter $wql -Property Name,PNPDeviceID,ConfigManagerErrorCode,Service |
  Select-Object -First 32 | ForEach-Object {
    $port = $null
    if ($_.PNPDeviceID -match '^FTDIBUS\\VID_0403\+PID_([0-9A-F]{4})\+') {
      $pidText = $Matches[1]
      $role = 'port'
      if ($_.Name -match '\((COM[0-9]{1,4})\)$') { $port = $Matches[1] }
    } elseif ($_.PNPDeviceID -match '^USB\\VID_0403&PID_([0-9A-F]{4})(?:&MI_[0-9A-F]{2})?\\') {
      $pidText = $Matches[1]
      $role = 'converter'
    } else { return }
    [ordered]@{ productId = $pidText; role = $role; port = $port; problemCode = $_.ConfigManagerErrorCode; service = $_.Service }
  }
)
[ordered]@{ packages = $packages; devices = $devices } | ConvertTo-Json -Depth 4 -Compress
`);
}

async function installWindowsFtdi(directory, productIds, { run = powershell } = {}) {
  if (typeof directory !== 'string' || !path.win32.isAbsolute(directory) || /^[\\/]{2}/.test(directory) ||
      !/^[A-Za-z]:[\\/]/.test(directory) || directory.slice(2).includes(':') || /[\u0000-\u001f]/.test(directory) ||
      !Array.isArray(productIds) || !productIds.length || productIds.length > 32 ||
      !productIds.every(pid => typeof pid === 'string' && /^[0-9A-F]{4}$/.test(pid))) return { ok: false, code: 'untrusted-package' };
  const encoded = Buffer.from(JSON.stringify({ directory, productIds }), 'utf8').toString('base64');
  return run("$data = '" + encoded + "'\n" + String.raw`${nativeProbe}
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($data)) | ConvertFrom-Json
$held = @{}
$locks = @()
$child = $null
$answer = [ordered]@{ ok = $false; code = 'untrusted-package' }
function Assert-Ordinary([string]$file) {
  if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'REPARSE_POINT' }
}
try {
  $directory = [IO.Path]::GetFullPath($payload.directory)
  $anchor = [IO.DirectoryInfo]::new($directory)
  if ([IO.DriveInfo]::new($anchor.Root.FullName).DriveType -notin @([IO.DriveType]::Fixed, [IO.DriveType]::Removable)) { throw 'NOT_LOCAL' }
  $ancestors = [Collections.Generic.List[string]]::new()
  while ($null -ne $anchor.Parent) {
    $ancestors.Insert(0, $anchor.FullName)
    $anchor = $anchor.Parent
  }
  if (!$ancestors.Count) { throw 'NOT_PACKAGE_DIRECTORY' }
  foreach ($ancestor in $ancestors) {
    $locks += [FtdiDriverProbe]::HoldDirectory($ancestor)
    Assert-Ordinary $ancestor
  }
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'AMD64') {'amd64'} elseif ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {'arm64'} else { throw 'UNSUPPORTED_ARCH' }
  $folders = @($directory)
  foreach ($sub in @('amd64', 'arm64', 'i386')) {
    $folder = Join-Path $directory $sub
    if (![IO.Directory]::Exists($folder)) { continue }
    $locks += [FtdiDriverProbe]::HoldDirectory($folder)
    Assert-Ordinary $folder
    $folders += $folder
  }
  foreach ($folder in $folders) {
    $count = 0
    foreach ($file in [IO.Directory]::EnumerateFiles($folder)) {
      if (++$count -gt 128) { throw 'PACKAGE_LIMIT' }
      $held[$file] = [FtdiDriverProbe]::HoldFile($file)
      Assert-Ordinary $file
      if ([IO.FileInfo]::new($file).Length -gt 16777216) { throw 'PACKAGE_LIMIT' }
    }
  }
  $verifiedVersions = @()
  foreach ($base in @('ftdibus', 'ftdiport')) {
    $inf = Join-Path $directory ($base + '.inf')
    $cat = Join-Path $directory ($base + '.cat')
    if (!$held.ContainsKey($inf) -or !$held.ContainsKey($cat)) { throw 'MISSING_INF_OR_CATALOG' }
    $identity = [FtdiDriverProbe]::Identity($inf, $false)
    if (!$identity -or ![FtdiDriverProbe]::Matches($inf, $arch, [string[]]$payload.productIds)) { throw 'UNTRUSTED_FTDI_INF' }
    $verifiedVersions += $identity[2]
  }
  if (!$verifiedVersions[0] -or $verifiedVersions[0] -cne $verifiedVersions[1]) { throw 'DRIVER_VERSION_MISMATCH' }
  # Do not elevate user-supplied scripts or installers. The only elevated process runs two exact OS commands.
  $encodedDirectory = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($directory))
  $script = @'
$ErrorActionPreference = 'Stop'
$r = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__DIRECTORY__'))
$tool = Join-Path ([Environment]::SystemDirectory) 'pnputil.exe'
$reboot = $false
foreach ($name in @('ftdibus.inf', 'ftdiport.inf')) {
  & $tool '/add-driver' (Join-Path $r $name) '/install'
  if ($LASTEXITCODE -notin @(0, 3010)) { exit $LASTEXITCODE }
  if ($LASTEXITCODE -eq 3010) { $reboot = $true }
}
if ($reboot) { exit 3010 }
exit 0
'@
  $script = $script.Replace('__DIRECTORY__', $encodedDirectory)
  $command = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  $exe = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
  $answer.code = 'install-failed'
  $child = Start-Process -FilePath $exe -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$command) -Verb RunAs -WindowStyle Hidden -Wait -PassThru
  $answer.ok = $child.ExitCode -in @(0, 3010)
  $answer.code = if ($child.ExitCode -eq 0) { 'installer-exited' } elseif ($child.ExitCode -eq 3010) { 'restart-required' } else { 'install-failed' }
} catch {
  for ($cause = $_.Exception; $cause; $cause = $cause.InnerException) {
    if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) { $answer.code = 'cancelled'; break }
  }
} finally {
  if ($child) { $child.Dispose() }
  foreach ($resource in $held.Values) { $resource.Dispose() }
  foreach ($resource in $locks) { $resource.Dispose() }
}
$answer | ConvertTo-Json -Compress
`, 30 * 60_000);
}

module.exports = { queryWindowsFtdi, installWindowsFtdi };
