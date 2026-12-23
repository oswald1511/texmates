using System;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.IO;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
// Laboratorio x64. Solo para documentos sintéticos en la instancia aislada.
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
  [DllImport("userenv.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
  static extern int DeriveAppContainerSidFromAppContainerName(string name,out IntPtr sid);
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
  [DllImport("kernel32",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long created,out long exited,out long kernel,out long user);
  [DllImport("kernel32")]static extern bool TerminateProcess(IntPtr h,uint code);
  [DllImport("advapi32",SetLastError=true)]static extern bool OpenProcessToken(IntPtr h,int access,out IntPtr token);
  [DllImport("advapi32",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int type,out int flag,int size,out int len);
  [DllImport("advapi32",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int type,IntPtr buffer,int size,out int len);
  void VerifyToken(IntPtr token){
    // TokenCapabilities (30) y TokenAppContainerSid (31).
    foreach(int type in new[]{30,31}){
      int size,length;
      GetTokenInformation(token,type,IntPtr.Zero,0,out size);
      if(size<(type==30 ? sizeof(int) : IntPtr.Size) || size>65536)throw new Exception("Token inválido");
      var buffer=Marshal.AllocHGlobal(size);
      try{
        Check(GetTokenInformation(token,type,buffer,size,out length));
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
  public string ProfileName { get { return name; } }
  public static string ProfileSid(string profile){
    IntPtr value;
    Marshal.ThrowExceptionForHR(DeriveAppContainerSidFromAppContainerName(profile,out value));
    try { return new SecurityIdentifier(value).Value; }
    finally { FreeSid(value); }
  }
  public Native(){Marshal.ThrowExceptionForHR(CreateAppContainerProfile(name,name,name,IntPtr.Zero,0,out sid));}
  // El dueño de la sesión conserva el SID asignado en las ACL del disco.
  // El almacenamiento privado del perfil se descarta entre trabajos.
  public void ResetProfile(string profile){
    RemoveProfile(profile);
    IntPtr next;
    Marshal.ThrowExceptionForHR(CreateAppContainerProfile(profile,profile,profile,IntPtr.Zero,0,out next));
    try{
      if(new SecurityIdentifier(next).Value!=Sid)throw new IOException("Cambió la identidad del perfil");
    }finally{FreeSid(next);}
  }
  public void RemoveProfile(string profile){
    Guid parsed;
    IntPtr expected;
    if(!profile.StartsWith("Texmates.Lab.",StringComparison.Ordinal) ||
       !Guid.TryParseExact(profile.Substring("Texmates.Lab.".Length),"N",out parsed))
      throw new ArgumentException("Perfil no válido");
    Marshal.ThrowExceptionForHR(DeriveAppContainerSidFromAppContainerName(profile,out expected));
    try{
      if(new SecurityIdentifier(expected).Value!=Sid)throw new ArgumentException("Identidad incorrecta");
    }finally{FreeSid(expected);}
    int result=DeleteAppContainerProfile(profile);
    if(result!=unchecked((int)0x80070002))Marshal.ThrowExceptionForHR(result);
    string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Packages",profile);
    if(Directory.Exists(path))throw new IOException("El perfil conserva datos del trabajo anterior");
  }
  GCHandle borrowedSid;
  public Native(string existingSid){
    if(!existingSid.StartsWith("S-1-15-2-",StringComparison.Ordinal))throw new ArgumentException();
    var identity=new SecurityIdentifier(existingSid);
    var bytes=new byte[identity.BinaryLength];
    identity.GetBinaryForm(bytes,0);
    borrowedSid=GCHandle.Alloc(bytes,GCHandleType.Pinned);
    sid=borrowedSid.AddrOfPinnedObject();
  }
  public void Dispose(){
    if(sid==IntPtr.Zero)return;
    if(borrowedSid.IsAllocated){borrowedSid.Free();sid=IntPtr.Zero;return;}
    FreeSid(sid);sid=IntPtr.Zero;
    Marshal.ThrowExceptionForHR(DeleteAppContainerProfile(name));
  }
  public void EditorPass(string root,string wd,bool bibliography){
    Run(root,wd,15000,null,true,bibliography);
  }
  string packageEnvironment = "";
  public void SetExtras(string directory){
    if(!Path.IsPathRooted(directory) || Path.GetFullPath(directory)!=directory)throw new ArgumentException();
    packageEnvironment="TEXMFHOME="+directory.Replace('\\','/')+"/tex/texmf-local\0";
  }
  public void ConvertFigure(string root,string wd){
    Run(root,wd,15000,figure:true);
  }
  public long peak=0;
  public long cpuTicks=0;
  public Task<double> Test(string root,string wd,int passes){
    return Test(root,wd,passes,15000);
  }
  public Task<double> Test(string root,string wd,int passes,uint timeout){
    if(timeout==0 || timeout>15000)throw new ArgumentOutOfRangeException("timeout");
    return Task.Run(()=>{var watch=Stopwatch.StartNew();for(int i=0;i<passes;i++)Run(root,wd,timeout);return watch.Elapsed.TotalMilliseconds;});
  }
  public enum Probe { Network, Write, Memory, LimitedMemory, Disk, Folder }
  public void CheckResources(string root,string wd,Probe probe){
    if(!Enum.IsDefined(typeof(Probe),probe))throw new ArgumentException();
    Run(root,wd,15000,probe);
  }
  public class DiskLimitException : IOException {
    public DiskLimitException():base("Se superó el umbral de almacenamiento temporal"){}
  }
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,
    uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32",SetLastError=true)]
  static extern bool GetFileSizeEx(SafeFileHandle file,out long length);
  static long CurrentLength(string path){
    // La enumeración puede informar cero hasta el cierre del escritor.
    // Solo metadatos, OPEN_EXISTING y FILE_FLAG_OPEN_REPARSE_POINT.
    using(var file=CreateFileW(path,0,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
    if(file.IsInvalid){
      int error=Marshal.GetLastWin32Error();
      if(error==2 || error==3)return 0; // temporal eliminado entre consultas
      throw new Win32Exception(error);
    }
    long length;
    Check(GetFileSizeEx(file,out length));
    return length;
    }
  }
  // Umbral de intervención, no una cuota física. No seguir enlaces del trabajo.
  static void CheckSpace(string wd,long remaining){
    var dirs=new System.Collections.Generic.Stack<DirectoryInfo>();
    dirs.Push(new DirectoryInfo(wd));
    int entries=0;
    while(dirs.Count!=0){
      foreach(var item in dirs.Pop().EnumerateFileSystemInfos()){
        if(++entries>4096 || (item.Attributes & FileAttributes.ReparsePoint)!=0)
          throw new IOException("Árbol temporal inválido");
        if(item is DirectoryInfo)dirs.Push((DirectoryInfo)item);
        else if((remaining-=CurrentLength(item.FullName))<0)throw new DiskLimitException();
      }
    }
  }
  static void WaitForJob(IntPtr process,string wd,uint timeout,long budget){
    var clock=Stopwatch.StartNew();
    while(true){
      long left=timeout-clock.ElapsedMilliseconds;
      uint status=WaitForSingleObject(process,(uint)Math.Max(0,Math.Min(left,10)));
      if(status==0){CheckSpace(wd,budget);return;}
      Check(status==258);
      if(clock.ElapsedMilliseconds>=timeout)throw new TimeoutException("Se alcanzó el límite de tiempo");
      CheckSpace(wd,budget);
    }
  }
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern bool DefineDosDevice(uint flags,string name,string target);
  void Run(string root,string wd,uint timeout,Probe? probe=null,bool editor=false,bool bibliography=false,bool figure=false){
    if(new DriveInfo(Path.GetPathRoot(wd)).AvailableFreeSpace<1024L*1024*1024)
      throw new IOException("Se requiere 1 GiB libre para compilar");
    // Kpathsea enumera cada antecesor del ejecutable. El alias DOS sin letra
    // evita conceder permisos fuera del motor; no monta ningún volumen.
    string alias="TM"+Guid.NewGuid().ToString("N");
    Check(DefineDosDevice(8,alias,root));
    try{ RunFolder(root,wd,timeout,probe,editor,bibliography,figure,alias); }
    finally{ Check(DefineDosDevice(14,alias,root)); }
  }
  void RunFolder(string root,string wd,uint timeout,Probe? probe,bool editor,bool bibliography,bool figure,string alias){
    string exe=root+@"\tex\bin\windows\"+(figure?"pdftoppm.exe":probe.HasValue?"ResourceProbe.exe":bibliography?"bibtex.exe":"pdflatex.exe");
    string args=figure?"-f 1 -l 1 -singlefile -cropbox -scale-to 3508 -png figure.pdf figure":
      probe.HasValue?probe.Value.ToString():bibliography?"main":
      "-no-shell-escape -interaction=nonstopmode -halt-on-error "+(editor?"-file-line-error ":"")+"main.tex";
    long budget=probe==Probe.Disk?1024*1024:128L*1024*1024;
    CheckSpace(wd,budget);
    using(var output=new FileStream(wd+@"\stdout.txt",FileMode.Create,FileAccess.Write,FileShare.Read|FileShare.Inheritable))
    using(var input=new FileStream(wd+@"\main.tex",FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Inheritable)){
    var s=new Startup{cb=Marshal.SizeOf<Startup>(),flags=256,output=output.SafeFileHandle.DangerousGetHandle(),error=output.SafeFileHandle.DangerousGetHandle(),input=input.SafeFileHandle.DangerousGetHandle()};
    var caps=new Caps{sid=sid};
    var pi=new Info();
    var job=CreateJobObjectW(IntPtr.Zero,IntPtr.Zero);
    var windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
    var env=Marshal.StringToHGlobalUni(
      String.Format("APPDATA={0}\0HOME={0}\0LOCALAPPDATA={0}\0openin_any=p\0openout_any=p\0"+
      "PATH={1};{2}\\System32\0SystemRoot={2}\0"+
      "TEMP={0}\0TEXMFCNF={4};{4}/texmf-dist/web2c\0{3}TEXMFROOT={4}\0TMP={0}\0USERPROFILE={0}\0WINDIR={2}\0",
      wd,Path.GetDirectoryName(exe),windows,packageEnvironment,root.Replace('\\','/')+"/tex"));
    IntPtr size=IntPtr.Zero,token=IntPtr.Zero;
    var handles=GCHandle.Alloc(new[]{s.input,s.output},GCHandleType.Pinned);
    bool initialized=false;
    try {
      var limits=new Limits{flags=0x2000|0x200|8,active=1,jobMem=(UIntPtr)((probe==Probe.LimitedMemory?64:512)*1024*1024)};
      Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf<Limits>()));
      InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
      s.list=Marshal.AllocHGlobal(size);
      Check(InitializeProcThreadAttributeList(s.list,2,0,ref size));
      initialized=true;
      Check(AddHandles(s.list,0,(IntPtr)0x20002,handles.AddrOfPinnedObject(),(IntPtr)16,IntPtr.Zero,IntPtr.Zero));
      Check(UpdateProcThreadAttribute(s.list,0,(IntPtr)0x20009,ref caps,(IntPtr)Marshal.SizeOf<Caps>(),IntPtr.Zero,IntPtr.Zero));
      // BibTeX interpreta '?' como comodín y solo necesita el alias en argv[0].
      string argv0=probe.HasValue || figure ? exe : (bibliography ? @"\\.\" : @"\\?\")+alias+exe.Substring(root.Length);
      Check(CreateProcessW(bibliography?exe:argv0,new StringBuilder("\""+argv0+"\" "+args),IntPtr.Zero,IntPtr.Zero,true,0x08080404,env,wd,ref s,out pi));
      Check(AssignProcessToJobObject(job,pi.process));
      Check(OpenProcessToken(pi.process,8,out token));
      int flag,len;
      Check(GetTokenInformation(token,29,out flag,4,out len));
      if(flag!=1)throw new Exception("No AppContainer");
      VerifyToken(token);
      Limits actual;
      Check(QueryInformationJobObject(job,9,out actual,Marshal.SizeOf<Limits>(),IntPtr.Zero));
      if((actual.flags & limits.flags)!=limits.flags || actual.active!=1 || actual.jobMem!=limits.jobMem)
        throw new Exception("Límites de recursos incorrectos");
      Check(ResumeThread(pi.thread)!=uint.MaxValue);
      try{WaitForJob(pi.process,wd,timeout,budget);}
      catch{
        TerminateProcess(pi.process,1);
        if(WaitForSingleObject(pi.process,5000)!=0)throw new Exception("No se confirmó el cierre");
        throw;
      }
      uint code;Check(GetExitCodeProcess(pi.process,out code));
      long created,exited,kernel,user;
      Check(GetProcessTimes(pi.process,out created,out exited,out kernel,out user));
      cpuTicks+=kernel+user;
      Check(QueryInformationJobObject(job,9,out limits,Marshal.SizeOf<Limits>(),IntPtr.Zero));
      peak=Math.Max(peak,(long)limits.peakJob.ToUInt64());
      if(code!=0)throw new Exception((figure?"pdftoppm":probe.HasValue?"Prueba "+probe:bibliography?"bibtex":"pdflatex")+" "+code.ToString("X")+" "+wd);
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
}
