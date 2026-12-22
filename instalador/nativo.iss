[Setup]
AppId=TexmatesNativeTest
AppName=Texmates Nativo (laboratorio)
AppVersion=0.1.0
DefaultDirName={localappdata}\Programs\TexmatesNativeTest
DefaultGroupName=Texmates Nativo
PrivilegesRequired=lowest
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
WelcomeLabel2=Prueba local de pdfLaTeX en Windows. Usá documentos descartables. El primer inicio y la desinstalación requieren permiso para administrar dos discos de trabajo. No se publica en Internet.
[Files]
Source: "{#GetEnv('TEXMATES_STAGE')}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\Texmates Nativo"; Filename: "{app}\Texmates.exe"; WorkingDir: "{app}"
[UninstallDelete]
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4193\assets\*.br"
Type: files; Name: "{app}\motor\*.lock"
[Code]
function InitializeUninstall(): Boolean;
var Code: Integer;
begin
  Result := Exec(ExpandConstant('{app}\node.exe'), 'nativo.mjs retirar', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  if not Result then
    SuppressibleMsgBox('Cerrá el laboratorio y autorizá el retiro de los discos antes de desinstalar.', mbError, MB_OK, IDOK);
end;
