using System;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.IO;
using System.Threading.Tasks;
// Laboratorio x64. Solo para los documentos sintéticos de probar-windows.ps1.
namespace Texmates.Lab {
public class Native : IDisposable {
  [StructLayout(LayoutKind.Sequential)] struct Caps {public IntPtr sid,arr;public int count,reserved;}
  [StructLayout(LayoutKind.Sequential)] struct Info { public IntPtr process,thread; public int pid,tid;}
  [StructLayout(LayoutKind.Sequential)] struct Startup {
    public int cb; public IntPtr r,desk,title; public int x,y,xsize,ysize,xc,yc,fill,flags;
    public short show,res; public IntPtr extra,input,output,error,list;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public long processTime,jobTime; public uint flags; public UIntPtr min,max;public uint active;
    public UIntPtr affinity;public uint priority,scheduling;
    public ulong a,b,c,d,e,f; public UIntPtr procMem,jobMem,peakProc,peakJob;
  }
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)]static extern int CreateAppContainerProfile(string n,string display,string desc,IntPtr cap,uint count,out IntPtr sid);
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)]static extern int DeleteAppContainerProfile(string n);
  [DllImport("advapi32.dll")]static extern IntPtr FreeSid(IntPtr p);
  [DllImport("kernel32",SetLastError=true)]static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
  [DllImport("kernel32",SetLastError=true)]static extern bool UpdateProcThreadAttribute(IntPtr list,int flags,IntPtr attr,ref Caps value,IntPtr size,IntPtr prev,IntPtr ret);
  [DllImport("kernel32",SetLastError=true,EntryPoint="UpdateProcThreadAttribute")]static extern bool AddHandles(IntPtr list,int flags,IntPtr attr,IntPtr handles,IntPtr size,IntPtr prev,IntPtr ret);
  [DllImport("kernel32")]static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcessW(string exe,StringBuilder cmd,IntPtr p,IntPtr t,bool inherit,uint flags,IntPtr env,string wd,ref Startup startup,out Info pi);
  [DllImport("kernel32",SetLastError=true)]static extern IntPtr CreateJobObjectW(IntPtr attr,IntPtr name);
  [DllImport("kernel32",SetLastError=true)]static extern bool SetInformationJobObject(IntPtr job,int kind,ref Limits limits,int size);
  [DllImport("kernel32",SetLastError=true)]static extern bool QueryInformationJobObject(IntPtr job,int kind,out Limits limits,int size,IntPtr ret);
  [DllImport("kernel32",SetLastError=true)]static extern bool AssignProcessToJobObject(IntPtr job,IntPtr proc);
  [DllImport("kernel32",SetLastError=true)]static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32")]static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32")]static extern uint WaitForSingleObject(IntPtr h,uint ms);
  [DllImport("kernel32")]static extern bool GetExitCodeProcess(IntPtr h,out uint code);
  [DllImport("kernel32")]static extern bool TerminateProcess(IntPtr h,uint code);
  [DllImport("advapi32",SetLastError=true)]static extern bool OpenProcessToken(IntPtr h,int access,out IntPtr token);
  [DllImport("advapi32",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int type,out int flag,int size,out int len);
  [DllImport("advapi32",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int type,IntPtr buffer,int size,out int len);
  void VerifyToken(IntPtr token){
    // TokenCapabilities (30) y TokenAppContainerSid (31).
    foreach(int type in new[]{30,31}){
      GetTokenInformation(token,type,IntPtr.Zero,0,out int size);
      if(size<(type==30 ? sizeof(int) : IntPtr.Size) || size>65536)throw new Exception("Token inválido");
      var buffer=Marshal.AllocHGlobal(size);
      try{
        Check(GetTokenInformation(token,type,buffer,size,out int length));
        if(type==30 && Marshal.ReadInt32(buffer)!=0)
          throw new Exception("Capacidades inesperadas");
        if(type==31 && new SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value!=Sid)
          throw new Exception("El perfil no corresponde al proyecto");
      }finally{Marshal.FreeHGlobal(buffer);}
    }
  }
  static void Check(bool value,[System.Runtime.CompilerServices.CallerLineNumber]int line=0){if(!value)throw new Exception(line+": "+new Win32Exception(Marshal.GetLastWin32Error()).Message);}
  string name="Texmates.Lab."+Guid.NewGuid().ToString("N");
  IntPtr sid;
  public string Sid {get{return new SecurityIdentifier(sid).Value;}}
  public Native(){Marshal.ThrowExceptionForHR(CreateAppContainerProfile(name,name,name,IntPtr.Zero,0,out sid));}
  public void Dispose(){if(sid!=IntPtr.Zero){FreeSid(sid);sid=IntPtr.Zero;Marshal.ThrowExceptionForHR(DeleteAppContainerProfile(name));}}
  public long peak=0;
  public Task<double> Test(string root,string wd,int passes){
    return Test(root,wd,passes,15000);
  }
  public Task<double> Test(string root,string wd,int passes,uint timeout){
    if(timeout==0 || timeout>15000)throw new ArgumentOutOfRangeException(nameof(timeout));
    return Task.Run(()=>{var watch=Stopwatch.StartNew();for(int i=0;i<passes;i++)Run(root,wd,timeout);return watch.Elapsed.TotalMilliseconds;});
  }
  void Run(string root,string wd,uint timeout){
    string exe=root+@"\tex\bin\windows\pdflatex.exe";
    using var output=new FileStream(wd+@"\stdout.txt",FileMode.Create,FileAccess.Write,FileShare.Read|FileShare.Inheritable);
    using var input=new FileStream(wd+@"\main.tex",FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Inheritable);
    var s=new Startup{cb=Marshal.SizeOf<Startup>(),flags=256,output=output.SafeFileHandle.DangerousGetHandle(),error=output.SafeFileHandle.DangerousGetHandle(),input=input.SafeFileHandle.DangerousGetHandle()};
    var caps=new Caps{sid=sid};
    var pi=new Info();
    var job=CreateJobObjectW(IntPtr.Zero,IntPtr.Zero);
    var windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
    var env=Marshal.StringToHGlobalUni(
      $"APPDATA={wd}\0HOME={wd}\0LOCALAPPDATA={wd}\0openin_any=p\0openout_any=p\0"+
      $"PATH={Path.GetDirectoryName(exe)};{windows}\\System32\0SystemRoot={windows}\0"+
      $"TEMP={wd}\0TMP={wd}\0WINDIR={windows}\0");
    IntPtr size=IntPtr.Zero,token=IntPtr.Zero;
    var handles=GCHandle.Alloc(new[]{s.input,s.output},GCHandleType.Pinned);
    bool initialized=false;
    try {
      var limits=new Limits{flags=0x2000|0x200|8,active=1,jobMem=(UIntPtr)(512*1024*1024)};
      Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf<Limits>()));
      InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
      s.list=Marshal.AllocHGlobal(size);
      Check(InitializeProcThreadAttributeList(s.list,2,0,ref size));
      initialized=true;
      Check(AddHandles(s.list,0,(IntPtr)0x20002,handles.AddrOfPinnedObject(),(IntPtr)16,IntPtr.Zero,IntPtr.Zero));
      Check(UpdateProcThreadAttribute(s.list,0,(IntPtr)0x20009,ref caps,(IntPtr)Marshal.SizeOf<Caps>(),IntPtr.Zero,IntPtr.Zero));
      Check(CreateProcessW(exe,new StringBuilder("\""+exe+"\" -no-shell-escape -interaction=nonstopmode -halt-on-error main.tex"),IntPtr.Zero,IntPtr.Zero,true,0x08080404,env,wd,ref s,out pi));
      Check(AssignProcessToJobObject(job,pi.process));
      Check(OpenProcessToken(pi.process,8,out token));
      int flag,len;
      Check(GetTokenInformation(token,29,out flag,4,out len));
      if(flag!=1)throw new Exception("No AppContainer");
      VerifyToken(token);
      Check(QueryInformationJobObject(job,9,out Limits actual,Marshal.SizeOf<Limits>(),IntPtr.Zero));
      if((actual.flags & limits.flags)!=limits.flags || actual.active!=1 || actual.jobMem!=limits.jobMem)
        throw new Exception("Límites de recursos incorrectos");
      Check(ResumeThread(pi.thread)!=uint.MaxValue);
      uint status=WaitForSingleObject(pi.process,timeout);
      if(status==258){
        Check(TerminateProcess(pi.process,1));
        if(WaitForSingleObject(pi.process,5000)!=0)throw new Exception("No se confirmó el cierre");
        throw new TimeoutException("Se alcanzó el límite de tiempo");
      }
      Check(status==0);
      uint code;Check(GetExitCodeProcess(pi.process,out code));
      Check(QueryInformationJobObject(job,9,out limits,Marshal.SizeOf<Limits>(),IntPtr.Zero));
      peak=Math.Max(peak,(long)limits.peakJob.ToUInt64());
      if(code!=0)throw new Exception("pdflatex "+code.ToString("X")+" "+wd);
    }finally{
      if(pi.process!=IntPtr.Zero){TerminateProcess(pi.process,1);CloseHandle(pi.process);CloseHandle(pi.thread);}
      if(token!=IntPtr.Zero)CloseHandle(token);
      CloseHandle(job);Marshal.FreeHGlobal(env);
      if(initialized)DeleteProcThreadAttributeList(s.list);
      Marshal.FreeHGlobal(s.list);
      handles.Free();
      GC.KeepAlive(caps);
    }
  }
}
}
