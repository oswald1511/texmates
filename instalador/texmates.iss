#define Version "0.1.0"
#if GetEnv("TEXMATES_STAGE") == ""
  #error Usar instalador\crear.ps1 para preparar los archivos del instalador
#endif
[Setup]
AppId=Texmates
AppName=Texmates
AppVersion={#Version}
AppPublisher=Texmates
AppPublisherURL=https://github.com/oswald1511/texmates
DefaultDirName={localappdata}\Programs\Texmates
DefaultGroupName=Texmates
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
WizardStyle=modern
OutputDir=..\distribucion
OutputBaseFilename=Texmates-Setup
Compression=lzma2/fast
SolidCompression=yes
UninstallDisplayName=Texmates
VersionInfoVersion={#Version}.0

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[Messages]
WelcomeLabel2=Este asistente instalará Texmates para tu usuario de Windows.%n%nIncluye el servidor, el editor, Node.js y LaTeX. Al terminar se abrirá una consola para configurar Tailscale. Si falta, se descargará desde su sitio oficial y Windows podrá pedir permisos de administrador.%n%nEl servidor se publica en Internet solo cuando abrís Iniciar Texmates.
FinishedLabel=Texmates se instaló en tu equipo. Si quedó pendiente la conexión a Tailscale, abrí Configurar Texmates desde Inicio.%n%nPara publicar tu servidor, abrí Iniciar Texmates. La primera vez deberás autorizar Funnel.

[Tasks]
Name: "desktopicon"; Description: "Crear un acceso directo en el escritorio"

[Files]
Source: "{#GetEnv('TEXMATES_STAGE')}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
Source: "texmates.mjs"; DestDir: "{app}"; Flags: ignoreversion
Source: "instalar-tailscale.mjs"; DestDir: "{app}"; Flags: ignoreversion
Source: "Instalar.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "Iniciar Texmates.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Iniciar Texmates"; Filename: "{app}\Texmates.exe"; WorkingDir: "{app}"
Name: "{group}\Configurar Texmates"; Filename: "{app}\Instalar.bat"; WorkingDir: "{app}"
Name: "{autodesktop}\Iniciar Texmates"; Filename: "{app}\Texmates.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\Instalar.bat"; WorkingDir: "{app}"; StatusMsg: "Configurando Tailscale en la consola de Texmates…"; Flags: shellexec waituntilterminated skipifsilent

[UninstallDelete]
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\assets\*.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\busytex.js.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\texlive-pdf.js.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\texlive-pdf.data.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\texlive-basic.js.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\texlive-recommended.js.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\busytex.wasm.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\texlive-basic.data.br"
Type: files; Name: "{app}\cliente\dist-prueba-enlaces-4176\core\busytex\texlive-recommended.data.br"
