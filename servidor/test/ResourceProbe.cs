// Programa de prueba para .NET Framework, sin entradas del proyecto.
using System;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading;

static class ResourceProbe {
    [DllImport("kernel32", SetLastError=true)]
    static extern IntPtr VirtualAlloc(IntPtr address, UIntPtr size, uint allocation, uint protection);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool VirtualFree(IntPtr address, UIntPtr size, uint type);

    static bool Denied(string path) {
        try {
            using (File.Open(path,FileMode.CreateNew,FileAccess.Write)) {}
            return false;
        } catch (UnauthorizedAccessException) { return true; }
    }

    static int Main(string[] args) {
        try { return Run(args); }
        catch (Exception e) {
            Console.Error.WriteLine(e.ToString());
            return 22;
        }
    }

    static int Run(string[] args) {
        switch (args[0]) {
            case "Network":
                try {
                    using (var client = new TcpClient()) client.Connect("1.1.1.1",443);
                    return 10;
                } catch (SocketException e) {
                    return e.SocketErrorCode == SocketError.AccessDenied ? 0 : e.ErrorCode;
                }
            case "Write":
                File.WriteAllText("local.txt","ok");
                return Denied(@"..\externo.txt") && Denied(@"..\tex\externo.txt") &&
                    Denied(@"..\prueba1\externo.txt") ? 0 : 11;
            case "Memory":
            case "LimitedMemory":
                // Reservar y comprometer sin escribir las páginas.
                IntPtr memory = VirtualAlloc(IntPtr.Zero,(UIntPtr)(96*1024*1024),0x3000,4);
                int error = Marshal.GetLastWin32Error();
                if (memory != IntPtr.Zero && !VirtualFree(memory,UIntPtr.Zero,0x8000)) return 12;
                if (args[0]=="Memory") return memory != IntPtr.Zero ? 0 : 13;
                return memory == IntPtr.Zero && (error==8 || error==1455) ? 0 : 14;
            case "Volume":
                var drive = new DriveInfo(Path.GetPathRoot(Environment.CurrentDirectory));
                if (drive.TotalSize > 128L*1024*1024 || drive.DriveFormat!="NTFS") return 17;
                string other = File.ReadAllText("vecino.txt").Trim();
                if (other.Length!=2 || other[0]<'D' || other[0]>'Z' || other[1]!=':') return 20;
                if (!Denied(other+@"\job\externo.txt") || !Denied(@"..\externo.txt")) return 21;
                try {
                    using (var file = File.Open("llenado.bin",FileMode.CreateNew,FileAccess.Write)) {
                        var data = new byte[65536];
                        new Random(1).NextBytes(data);
                        for (int i=0;i<2049;i++) file.Write(data,0,data.Length);
                    }
                } catch (IOException e) {
                    return (e.HResult & 65535)==112 ? 0 : 18;
                }
                return 19;
            case "Disk":
                Directory.CreateDirectory("datos");
                using (var file = File.Create(@"datos\prueba.bin")) {
                    var block = new byte[65536];
                    for (int i=0;i<32;i++) {
                        file.Write(block,0,block.Length);
                        file.Flush();
                        Thread.Sleep(25);
                    }
                }
                return 15;
            default: return 16;
        }
    }
}
