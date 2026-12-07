param([uint32]$TargetPid = 0)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ConsoleQuickEdit {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint mode);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  public static void Disable(uint targetPid) {
    bool reattached = false;
    if (targetPid > 0) {
      FreeConsole();
      reattached = AttachConsole(targetPid);
      if (!reattached) return;
    }
    try {
      IntPtr h = CreateFileW("CONIN$", 0xC0000000u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero);
      if (h == IntPtr.Zero || h == new IntPtr(-1)) return;
      try {
        uint mode = 0;
        if (GetConsoleMode(h, out mode)) {
          SetConsoleMode(h, (mode & ~0x0040u) | 0x0080u);
        }
      } finally {
        CloseHandle(h);
      }
    } finally {
      if (reattached) FreeConsole();
    }
  }
}
"@
[ConsoleQuickEdit]::Disable($TargetPid)
