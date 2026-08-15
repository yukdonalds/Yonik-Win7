// Compile:
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:library /r:System.Drawing.dll /out:bin\YkThumbnailProvider.dll YkThumbnailProvider.cs
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[assembly: ComVisible(true)]
[assembly: AssemblyTitle("YOINK YK Thumbnail Provider")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: Guid("A1B2C3D4-E5F6-7890-ABCD-EF1234567890")]

namespace YoinkThumb
{
    public enum WTS_ALPHATYPE
    {
        WTSAT_UNKNOWN = 0,
        WTSAT_RGB = 1,
        WTSAT_ARGB = 2,
    }

    [ComImport]
    [Guid("e357fccd-a995-4576-b01f-234630154e96")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IThumbnailProvider
    {
        void GetThumbnail(uint cx, out IntPtr phbmp, out WTS_ALPHATYPE pdwAlpha);
    }

    [ComImport]
    [Guid("b824b49d-22ac-4161-ac8a-9916e8fa3f7f")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IInitializeWithStream
    {
        void Initialize(IStream pstream, uint grfMode);
    }

    [ComImport]
    [Guid("b7d14566-1748-4db7-9f6f-46e0b4bfad0a")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IInitializeWithFile
    {
        void Initialize([MarshalAs(UnmanagedType.LPWStr)] string pszFilePath, uint grfMode);
    }

    [ComImport]
    [Guid("0000010b-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [ComImport]
    [Guid("000214eb-0000-0000-c000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IExtractIconW
    {
        [PreserveSig]
        int GetIconLocation(
            uint uFlags,
            [MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconFile,
            uint cchMax,
            out int piIndex,
            out uint pwFlags);

        [PreserveSig]
        int Extract(
            [MarshalAs(UnmanagedType.LPWStr)] string pszFile,
            uint nIconIndex,
            out IntPtr phiconLarge,
            out IntPtr phiconSmall,
            uint nIconSize);
    }

    /// <summary>
    /// Explorer thumbnail + icon handler for .yk (PNG bytes + optional ykJS chunk).
    /// Installed under %LOCALAPPDATA%\YOINK (mscoree breaks on OneDrive paths with spaces).
    /// Icon handler is what makes Large Icons view show the capture instead of the app icon.
    /// </summary>
    [ComVisible(true)]
    [Guid("E8B7C2A1-4D5E-4F6A-9B0C-1D2E3F4A5B6C")]
    [ClassInterface(ClassInterfaceType.None)]
    [ProgId("YoinkThumb.YkThumbnailProvider")]
    public class YkThumbnailProvider : IThumbnailProvider, IInitializeWithStream, IInitializeWithFile, IPersistFile, IExtractIconW
    {
        private const uint GIL_DONTCACHE = 0x0010;
        private const uint GIL_NOTFILENAME = 0x0008;
        private const uint GIL_PERINSTANCE = 0x0001;
        private const int S_OK = 0;
        private const int S_FALSE = 1;

        private byte[] _data;
        private string _path;

        public void Initialize(IStream pstream, uint grfMode)
        {
            if (pstream == null) throw new ArgumentNullException("pstream");
            _data = ReadStream(pstream);
            _path = null;
        }

        public void Initialize(string pszFilePath, uint grfMode)
        {
            if (string.IsNullOrEmpty(pszFilePath))
                throw new ArgumentNullException("pszFilePath");
            _path = pszFilePath;
            _data = File.ReadAllBytes(pszFilePath);
        }

        public void GetClassID(out Guid pClassID)
        {
            pClassID = new Guid("E8B7C2A1-4D5E-4F6A-9B0C-1D2E3F4A5B6C");
        }

        public int IsDirty()
        {
            return S_FALSE;
        }

        public void Load(string pszFileName, uint dwMode)
        {
            Initialize(pszFileName, dwMode);
        }

        public void Save(string pszFileName, bool fRemember)
        {
            throw new NotImplementedException();
        }

        public void SaveCompleted(string pszFileName) { }

        public void GetCurFile(out string ppszFileName)
        {
            ppszFileName = _path;
        }

        public int GetIconLocation(
            uint uFlags,
            StringBuilder pszIconFile,
            uint cchMax,
            out int piIndex,
            out uint pwFlags)
        {
            piIndex = 0;
            // Per-file icon generated in Extract — do not use electron.exe association
            pwFlags = GIL_NOTFILENAME | GIL_DONTCACHE | GIL_PERINSTANCE;
            if (pszIconFile != null && cchMax > 0)
            {
                pszIconFile.Length = 0;
                if (!string.IsNullOrEmpty(_path))
                {
                    string s = _path;
                    if (s.Length >= cchMax) s = s.Substring(0, (int)cchMax - 1);
                    pszIconFile.Append(s);
                }
            }
            return S_OK;
        }

        public int Extract(
            string pszFile,
            uint nIconIndex,
            out IntPtr phiconLarge,
            out IntPtr phiconSmall,
            uint nIconSize)
        {
            phiconLarge = IntPtr.Zero;
            phiconSmall = IntPtr.Zero;
            EnsureData(pszFile);

            uint large = nIconSize & 0xFFFF;
            uint small = (nIconSize >> 16) & 0xFFFF;
            if (large == 0) large = 32;
            if (small == 0) small = 16;

            phiconLarge = CreateIconFromPng((int)large);
            phiconSmall = CreateIconFromPng((int)small);
            return S_OK;
        }

        public void GetThumbnail(uint cx, out IntPtr phbmp, out WTS_ALPHATYPE pdwAlpha)
        {
            phbmp = IntPtr.Zero;
            pdwAlpha = WTS_ALPHATYPE.WTSAT_ARGB;
            EnsureData(null);
            if (_data == null || _data.Length < 8)
                throw new COMException("No data", unchecked((int)0x80004005));

            using (var bmp = RenderPng((int)Math.Max(1, cx)))
            {
                phbmp = bmp.GetHbitmap(Color.FromArgb(0, 0, 0, 0));
            }
        }

        private void EnsureData(string fallbackPath)
        {
            if (_data != null && _data.Length > 0) return;
            string path = !string.IsNullOrEmpty(_path) ? _path : fallbackPath;
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                throw new COMException("No data", unchecked((int)0x80004005));
            _path = path;
            _data = File.ReadAllBytes(path);
        }

        private IntPtr CreateIconFromPng(int size)
        {
            using (var bmp = RenderPng(size))
            {
                IntPtr hicon = bmp.GetHicon();
                // Explorer owns the returned handle and will DestroyIcon it
                IntPtr copy = CopyIcon(hicon);
                DestroyIcon(hicon);
                if (copy == IntPtr.Zero)
                    throw new COMException("CopyIcon failed", unchecked((int)0x80004005));
                return copy;
            }
        }

        private Bitmap RenderPng(int size)
        {
            using (var ms = new MemoryStream(_data, false))
            using (var src = Image.FromStream(ms, false, false))
            {
                int w = src.Width;
                int h = src.Height;
                if (w <= 0 || h <= 0) throw new COMException("Bad image", unchecked((int)0x80004005));

                float scale = Math.Min(size / (float)w, size / (float)h);
                int dw = Math.Max(1, (int)Math.Round(w * scale));
                int dh = Math.Max(1, (int)Math.Round(h * scale));

                var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
                using (var g = Graphics.FromImage(bmp))
                {
                    g.Clear(Color.Transparent);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    int x = (size - dw) / 2;
                    int y = (size - dh) / 2;
                    g.DrawImage(src, x, y, dw, dh);
                }
                return bmp;
            }
        }

        private static byte[] ReadStream(IStream pstream)
        {
            using (var ms = new MemoryStream())
            {
                var buf = new byte[8192];
                IntPtr bytesReadPtr = Marshal.AllocHGlobal(sizeof(int));
                try
                {
                    while (true)
                    {
                        pstream.Read(buf, buf.Length, bytesReadPtr);
                        int read = Marshal.ReadInt32(bytesReadPtr);
                        if (read <= 0) break;
                        ms.Write(buf, 0, read);
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(bytesReadPtr);
                }
                return ms.ToArray();
            }
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr CopyIcon(IntPtr hIcon);
    }
}
