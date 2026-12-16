# Texmates

Editor colaborativo de LaTeX para grupos chicos. Una persona **aloja el servidor en su PC** y comparte un enlace. Los demás editan desde el navegador, incluso desde otra red. Cada navegador genera su propio PDF al pulsar **Compilar PDF**.

| Si querés… | Qué necesitás |
| --- | --- |
| Editar o leer un documento que te compartieron | Abrí el enlace completo en un navegador actualizado. No necesitás instalar Texmates, tener cuenta ni usar Tailscale. |
| Alojar tu propio servidor | Seguí la guía para Windows de abajo. Tu PC guarda los proyectos y debe estar encendida, sin suspenderse y con Internet mientras trabajen. |
| Modificar el programa | Consultá [Desarrollo desde el código fuente](#desarrollo-desde-el-código-fuente). |

## Descargar para Windows

En [GitHub Releases](https://github.com/oswald1511/texmates/releases), buscá **Texmates-Setup.exe** en los archivos de la versión. Si todavía no aparece, el instalador está pendiente de publicación. **Source code (zip)** contiene el código para desarrollo, no el instalador.

### Requisitos del anfitrión

- Windows 11 de 64 bits (x64), acceso a Internet y un navegador actualizado. Probado con Chrome.
- Recomendación inicial: 8 GB de RAM y 4 GB libres en disco. No son mínimos medidos.
- Permiso de administrador para instalar Tailscale si falta. Necesitás poder iniciar sesión en Tailscale y habilitar [Funnel](https://tailscale.com/docs/features/tailscale-funnel) en tu red. El plan gratuito admite Funnel.
- El puerto local `4176` libre. El servidor escucha en `127.0.0.1`; no tenés que abrir puertos en el router.

El EXE incluye el cliente y el servidor compilados, Node.js portable, sus dependencias y los recursos de LaTeX. **No necesitás instalar por separado Node, npm, Git, PowerShell 7, un editor, Docker ni una distribución de LaTeX.** Tailscale se descarga del sitio oficial solo si falta. El instalador comprueba la descarga antes de ejecutarla.

### Primera instalación: qué tenés que hacer vos

1. Ejecutá **Texmates-Setup.exe** y seguí el asistente. Al terminar se abre la consola de configuración (`Instalar.bat`).
2. Si Windows te pide permiso para instalar **Tailscale**, aceptá la solicitud de administrador. Si ya está instalado, Texmates lo reutiliza.
3. **Conectá la PC a Tailscale.** Si no hay una sesión activa, abrí el enlace que muestra la consola, iniciá sesión con tu cuenta y confirmá la conexión del equipo si te lo pide. Comprobá que esa PC figure conectada en [Machines](https://console.tailscale.com/admin/machines). Para alojar Texmates alcanza con esa PC.
4. Cuando veas **Instalación completada**, presioná una tecla para cerrar el asistente. Después abrí **Iniciar Texmates** desde el escritorio o el menú Inicio. Este segundo paso es el que inicia el servidor y pide acceso público.

Si interrumpís la configuración, podés repetirla desde **Inicio → Configurar Texmates**.

### Activar Tailscale Funnel

**Solo lo hace quien aloja el servidor.** Iniciar sesión conecta la PC a Tailscale. Autorizar Funnel permite que otras personas abran Texmates desde Internet sin instalar Tailscale.

1. Dejá abierta la consola de **Iniciar Texmates**. Después de **Servidor listo**, buscá un enlace de autorización de Tailscale. Si ya aparece **TEXMATES ONLINE**, la autorización está resuelta.
2. Si aparece el enlace, abrilo en el navegador con la misma cuenta y aprobá **Enable Funnel**. Este enlace es para autorizar la publicación, no para compartir documentos. El asistente de Funnel normalmente configura HTTPS y los permisos necesarios.
3. Volvé a la consola. Si se cerró o el proceso terminó, abrí **Iniciar Texmates** otra vez. Esperá **TEXMATES ONLINE** y la dirección pública `https://…ts.net`. La primera vez, el nombre puede tardar hasta 10 minutos en funcionar.
4. Para verificar el acceso externo, abrí esa dirección en un celular con datos móviles y el Wi-Fi desactivado. Si aparecen **Crear documento** y **Unirse**, ya podés compartir un documento desde el editor.

#### Si no aparece la autorización o Tailscale dice que falta un permiso

Revisá estos ajustes en la red de Tailscale a la que pertenece la PC. Si ya están activos, dejalos así.

1. En [DNS](https://console.tailscale.com/admin/dns), buscá **MagicDNS** y elegí **Enable MagicDNS** si está desactivado.
2. En la misma página, buscá **HTTPS Certificates → Enable HTTPS**. Leé y aceptá el aviso si estás de acuerdo: el nombre completo del equipo aparecerá en el registro público de certificados. Funnel gestiona el certificado automáticamente.
3. En [Access controls](https://console.tailscale.com/admin/acls), desplegá **Funnel** y, si corresponde, elegí **Add Funnel to policy**. En una red compartida, pedile al administrador que autorice tu equipo en lugar de cambiar la política de toda la red.
4. Si la consola anterior sigue esperando, detenela con **Ctrl+C** y volvé a abrir **Iniciar Texmates**. El programa ejecuta Funnel por vos; no abras otro túnel en paralelo.

Guía oficial: [Tailscale Funnel: requisitos y resolución de problemas](https://tailscale.com/docs/features/tailscale-funnel).

### Arrancar y detener el servidor

- Cada vez que quieras trabajar, abrí **Iniciar Texmates** (`Iniciar Texmates.bat`). Se inicia manualmente y siempre con acceso público. No depende de una terminal de desarrollo.
- Dejá la ventana abierta. Para detener el servidor y su túnel, presioná **Ctrl+C** en esa ventana. Tailscale queda instalado. No se configura el inicio automático de Texmates con Windows.
- Para actualizar, detené Texmates y ejecutá el nuevo instalador con el mismo usuario de Windows. Para desinstalarlo, usá **Configuración → Aplicaciones → Aplicaciones instaladas**.

### Crear, compartir y compilar

1. En el inicio, elegí **Crear documento**. Cualquier persona con acceso a la dirección pública puede crear documentos dentro de los límites de la instancia.
2. En **Compartir**, elegí **Copiar enlace de edición** o **Copiar enlace de solo lectura**. Guardá el de edición en un lugar privado: no hay listado de proyectos ni recuperación por cuenta.
3. Enviá el enlace **completo, incluida la parte después de `#`**, solo a quienes deban tener ese permiso. Pueden abrirlo directamente o pegarlo en **Unirse**. El servidor valida el acceso por documento.
4. Pulsá **Compilar PDF**. La primera vez, cada navegador puede descargar cientos de MiB y tardar varios minutos. En celular tocá **PDF** para ver el resultado y **Código** para volver. Podés desplazarte entre páginas, hacer zoom y descargar el PDF.

Límites actuales por instancia: 30 proyectos, 4 creaciones por minuto, 16 conexiones WebSocket simultáneas (edición y presencia pueden usar dos por persona) y 50 MiB de documentos.

### Dónde quedan los datos

Cada anfitrión tiene su propio almacenamiento. El instalador guarda el programa en `%LOCALAPPDATA%\Programs\Texmates` por defecto y los datos en `%LOCALAPPDATA%\Texmates\datos`. Desinstalar el programa no borra esos datos. Una instalación nueva no importa automáticamente proyectos de otra PC ni de una copia de desarrollo.

Para un **backup manual**, detené el servidor y copiá la carpeta `datos` completa a un lugar privado. Conservá juntos:

- `prueba-enlaces-4176\`: contenido de los documentos.
- `prueba-enlaces-4176-proyectos.json`: registro privado de permisos.

Para restaurar, con el servidor detenido, guardá primero una copia del estado actual y recuperá ambos elementos del mismo backup. Los enlaces también dependen del dominio del anfitrión. Verificá la restauración antes de confiarle trabajos importantes. Nunca subas el registro, los documentos ni los enlaces reales al repositorio.

### Si algo falla

| Síntoma | Qué hacer |
| --- | --- |
| Windows no permite instalar Tailscale | Pedí permiso de administrador y volvé a abrir **Configurar Texmates**. |
| Tailscale no conecta | Abrí Tailscale, comprobá que la sesión esté activa y verificá tu conexión a Internet. |
| Puerto ocupado o servicio de Tailscale activo | Comprobá si ya abriste Texmates o si usás otro servicio de Serve/Funnel. Texmates no reemplaza el túnel existente. |
| No aparece **TEXMATES ONLINE** | Seguí [Activar Tailscale Funnel](#activar-tailscale-funnel) para revisar la autorización, MagicDNS y HTTPS. |
| Un compañero no entra | Verificá que la PC no esté suspendida, que el servidor siga abierto y que el enlace incluya el fragmento `#…`. |

## Desarrollo desde el código fuente

Estas instrucciones son para desarrollo en Windows (Node.js 22, npm y PowerShell 7). Los modos locales de diagnóstico son independientes del acceso directo del instalador.

1. Instalar dependencias una sola vez:
   ```powershell
   npm install --prefix servidor
   npm install --prefix cliente
   npm run preparar:busytex --prefix cliente
   ```
    El último paso descarga los recursos de BusyTeX, Babel-Spanish, `booktabs`,
    `xcolor` y las fuentes CM Super a `cliente/public/core/busytex/`. No se suben
   a Git y no hace falta repetirlo si ya están descargados.
2. Desde la carpeta raíz, iniciar todo:
   ```powershell
   .\iniciar.ps1
   ```
3. Abrir <http://localhost:4173>. El servidor escucha en `localhost:3001`.
   Para detener ambos procesos, presionar `Ctrl+C` en esa misma terminal.

El script no borra documentos ni detiene otros procesos. Si `3001` o `4173`
está ocupado, avisa antes de arrancar. Los documentos se conservan en
`servidor/automerge-repo-data/`, que no se sube a Git.

### Generar el instalador

Después de preparar las dependencias y los recursos, usá [Inno Setup](https://jrsoftware.org/isinfo.php) (probado con 7.1.1 x64). Solo lo necesita quien arma el EXE. Desde la raíz:

```powershell
.\instalador\crear.ps1 -Compilador 'C:\ruta\a\ISCC.exe'
```

El script descarga y verifica Node portable, compila el cliente y el servidor, instala las dependencias de producción en una carpeta temporal y genera `distribucion\Texmates-Setup.exe` junto con su SHA-256. Los archivos de `instalador\` son fuentes: los `.bat` se ejecutan desde la instalación terminada. Revisá el instalador en una PC limpia antes de publicar una versión en Releases.

### Instancia local de prueba

Ejecutá `.\iniciar.ps1 -Prueba` y abrí <http://127.0.0.1:4174>. Este modo
genera `cliente/dist-prueba/` y sirve el cliente compilado y los WebSockets
desde el mismo puerto. Puede funcionar en paralelo con la instancia habitual
y guarda sus documentos en `servidor/datos/prueba/`. Las dos carpetas están
ignoradas por Git.
Si el puerto está ocupado, podés elegir otro con `-PuertoPrueba 4175`;
en ese caso se usan `servidor/datos/prueba-4175/` y
`servidor/datos/invitacion-prueba-4175.txt`, además de una compilación separada.

En la pantalla de acceso, pegá el código de `servidor/datos/invitacion-prueba.txt`.
El archivo es local y queda fuera de Git. La invitación vence dos horas después
del arranque; reiniciar la instancia genera otra e invalida la anterior.
Es una invitación a toda la instancia de prueba, no a un documento específico.

Hay un máximo de 16 conexiones WebSocket simultáneas, contando edición y
presencia, y 50 MiB de archivos de Automerge. Si una escritura supera la cuota,
se pausa la sincronización, aparece un aviso y los datos guardados quedan en
disco. El aviso conserva abierto el editor para que puedas copiar cambios
que todavía no se hayan guardado.

Para preparar un origen externo, usá `.\iniciar.ps1 -Prueba -OrigenPrueba `
seguido del origen HTTPS exacto, sin ruta ni parámetros. El servidor sigue
escuchando solo en `127.0.0.1` en el puerto elegido; el túnel que termina
HTTPS se configura por separado. El script no lo activa.

### Prueba con enlaces por documento

Para probar el inicio sin invitación general, ejecutá
`.\iniciar.ps1 -Prueba -Enlaces -PuertoPrueba 4178` y abrí <http://127.0.0.1:4178>.
El inicio permite crear documentos y pegar un enlace. Desde el editor,
**Compartir** copia un enlace de edición o de solo lectura. La parte del
enlace que va después de `#` es el permiso para ese documento.

Este modo tiene datos separados. Admite hasta 30 proyectos, 4 nuevas
creaciones por minuto, 16 WebSockets y 50 MiB de documentos. Los proyectos
de los otros modos no se publican ni se migran automáticamente.

### Compilación

La compilación se hace en el navegador con pdfLaTeX (BusyTeX), solo al pulsar
**Compilar PDF**. En la instancia de prueba, la primera compilación muestra
el progreso de la descarga y puede tardar unos minutos a través de Funnel.
El navegador guarda los recursos para reutilizarlos en las siguientes
compilaciones. El paquete `texlyre-busytex` se distribuye bajo
[AGPL-3.0-or-later](https://github.com/TeXlyre/texlyre-busytex/blob/main/LICENSE).
El soporte de español de
[Babel-Spanish](https://ctan.org/pkg/babel-spanish) se distribuye bajo
LPPL 1.3 o posterior. Recursos adicionales: [booktabs](https://ctan.org/pkg/booktabs),
[xcolor](https://ctan.org/pkg/xcolor) y [CM Super](https://ctan.org/pkg/cm-super).
Código fuente de [Node.js](https://github.com/nodejs/node), [BusyTeX](https://github.com/busytex/busytex)
y [Texmates](https://github.com/oswald1511/texmates).
