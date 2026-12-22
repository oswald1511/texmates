// Servicio temporal del laboratorio. No interpreta documentos ni recibe rutas.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.ServiceProcess;
using Microsoft.Win32.SafeHandles;

sealed class DiskService : ServiceBase {
    [StructLayout(LayoutKind.Sequential)]
    struct Storage { public uint Device; public Guid Vendor; }
    [StructLayout(LayoutKind.Sequential)]
    struct OpenOptions {
        public uint Version, GetInfoOnly, ReadOnly;
        public Guid Resiliency;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct AttachOptions { public uint Version, Reserved; }

    [DllImport("virtdisk.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int OpenVirtualDisk(ref Storage type, string path, uint access, uint flags,
        ref OpenOptions options, out SafeFileHandle handle);
    [DllImport("virtdisk.dll")]
    static extern int AttachVirtualDisk(SafeFileHandle handle, byte[] descriptor, uint flags,
        uint providerFlags, ref AttachOptions options, IntPtr overlapped);

    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly SafeFileHandle[] disks = new SafeFileHandle[2];
    DiskService() {
        ServiceName = new DirectoryInfo(root).Name;
        CanStop = true;
        AutoLog = false;
    }
    static void Main() { ServiceBase.Run(new DiskService()); }
    protected override void OnStart(string[] args) {
        if (args.Length != 0) throw new ArgumentException();
        try {
            for (int i=0; i<2; i++) {
                string path = Path.Combine(root, "slot"+i+".vhdx");
                if ((File.GetAttributes(path) & FileAttributes.ReparsePoint)!=0)
                    throw new IOException("Invalid disk");
                var type = new Storage { Device=3, Vendor=new Guid("EC984AEC-A0F9-47e9-901F-71415A66345B") };
                var open = new OpenOptions { Version=2 };
                int error = OpenVirtualDisk(ref type,path,0,0,ref open,out disks[i]);
                if (error!=0) throw new Win32Exception(error);
                var sd = new RawSecurityDescriptor(File.ReadAllText(Path.Combine(root,"slot"+i+".sddl")).Trim());
                byte[] data = new byte[sd.BinaryLength];
                sd.GetBinaryForm(data,0);
                var attach = new AttachOptions { Version=1 };
                // Sin PERMANENT_LIFETIME: el montaje dura lo que dure el handle.
                error = AttachVirtualDisk(disks[i],data,0,0,ref attach,IntPtr.Zero);
                if (error!=0) throw new Win32Exception(error);
            }
        } catch (Exception ex) {
            OnStop();
            File.WriteAllText(Path.Combine(root,"service-error.txt"),ex.Message);
            throw;
        }
    }
    protected override void OnStop() {
        foreach (var disk in disks) if (disk!=null) disk.Dispose();
    }
}
