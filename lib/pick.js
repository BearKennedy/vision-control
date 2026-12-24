// Opens the Windows File Explorer folder picker and returns the chosen path ('' if cancelled).
const { execFile } = require('child_process');

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class Dlg {}
[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IItem {
  void BindToHandler(); void GetParent(); void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name); }
[ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDlg {
  [PreserveSig] int Show(IntPtr owner); void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
  void SetOptions(uint o); void GetOptions(out uint o); void SetDefaultFolder(IItem i); void SetFolder(IItem i); void GetFolder(); void GetCurrentSelection();
  void SetFileName(); void GetFileName(); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t); void SetOkButtonLabel(); void SetFileNameLabel(); void GetResult(out IItem i); }
public static class Picker {
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("shell32", CharSet=CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string p, IntPtr z, [In] ref Guid g, out IItem i);
  public static string Pick(string start) {
    var d = (IDlg)new Dlg(); uint o; d.GetOptions(out o); d.SetOptions(o | 0x20 | 0x40); // folders only, real folders only
    d.SetTitle("Choose a folder for the agent");
    var g = typeof(IItem).GUID; IItem i;
    if (!string.IsNullOrEmpty(start) && SHCreateItemFromParsingName(start, IntPtr.Zero, ref g, out i) == 0) d.SetFolder(i);
    int hr = d.Show(GetForegroundWindow());
    if (hr == unchecked((int)0x800704C7)) return ""; // cancelled
    Marshal.ThrowExceptionForHR(hr);
    string p; d.GetResult(out i); i.GetDisplayName(0x80058000, out p); return p;
  }
}
'@
[Console]::Write([Picker]::Pick($env:VISION_START))
`;

let open = false;
function pickFolder(start) {
  if (open) throw new Error('The folder window is already open');
  open = true;
  return new Promise((ok, no) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { env: { ...process.env, VISION_START: String(start || '') }, windowsHide: true, encoding: 'utf8' },
      (err, out) => { open = false; if (err) no(new Error('Could not open File Explorer')); else ok(out.replace(/^\uFEFF/, '').trim()); });
  });
}
module.exports = { pickFolder };
