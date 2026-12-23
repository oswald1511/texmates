[Setup]
AppId=TexmatesNativeMachineTest
AppName=Texmates Nativo (laboratorio)
AppVersion=0.2.0-alpha.1
ExtraDiskSpaceRequired=1300000000
DefaultDirName={autopf}\TexmatesNativeTest
DisableDirPage=yes
UsePreviousAppDir=no
DefaultGroupName=Texmates Nativo
PrivilegesRequired=admin
SetupArchitecture=x64
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
OutputDir=..\distribucion
OutputBaseFilename=Texmates-Nativo-Lab
Compression=lzma2/fast
SolidCompression=yes
DisableWelcomePage=no
[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"
[Messages]
WelcomeLabel2=Prueba experimental. Usá documentos descartables. Se descarga TeX Live, el verificador de PortableGit y un extractor temporal de 7-Zip. Se instala un servicio para dos discos de trabajo. Al abrir Texmates Nativo se instala Tailscale si hace falta y se publica en Internet. Para evitar la publicación elegí Solo local.
[Files]
Source: "{#GetEnv('TEXMATES_STAGE')}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\Texmates Nativo"; Filename: "{app}\Texmates.exe"; WorkingDir: "{app}"
Name: "{group}\Solo local"; Filename: "{app}\Texmates.exe"; Parameters: "local"; WorkingDir: "{app}"
[UninstallDelete]
Type: files; Name: "{app}\admin\fallo.txt"
Type: filesandordirs; Name: "{app}\motor\descargas"
Type: filesandordirs; Name: "{app}\motor\tex"
Type: filesandordirs; Name: "{app}\motor\verify"
Type: files; Name: "{app}\motor\fallo-motor.txt"
[Code]
var FalloServicio: Boolean;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if (CompareText(ExpandConstant('{app}'), ExpandConstant('{autopf}\TexmatesNativeTest')) <> 0)
     or DirExists(ExpandConstant('{app}')) then
    Result := 'Se requiere una instalación nueva en la carpeta predeterminada. Desinstalá primero el laboratorio anterior.';
end;

function Servicio(Accion: String): Boolean;
var Code: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + ExpandConstant('{app}\admin\servicio.ps1') + '" ' + Accion,
    ExpandConstant('{app}\admin'), SW_HIDE, ewWaitUntilTerminated, Code);
  Log('Servicio ' + Accion + ': ' + IntToStr(Code));
  Result := Result and (Code = 0) and (FileExists(ExpandConstant('{app}\admin\laboratorio.json')) = (Accion = 'crear'));
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    FalloServicio := True;
    WizardForm.StatusLabel.Caption := 'Descargando y verificando el motor. Puede tardar varios minutos…';
    FalloServicio := not Servicio('crear');
    if FalloServicio then
      SuppressibleMsgBox('No se pudo preparar el motor o los discos. Revisá Internet y el archivo admin\fallo.txt en la carpeta de instalación. Desinstalá Texmates Nativo antes de reintentar.', mbError, MB_OK, IDOK);
  end;
end;

function GetCustomSetupExitCode(): Integer;
begin
  if FalloServicio then Result := 42 else Result := 0;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    if not Servicio('retirar') then begin
      SuppressibleMsgBox('No se pudieron retirar los discos. Cerrá el laboratorio y volvé a intentar.', mbError, MB_OK, IDOK);
      Abort;
    end;
end;
