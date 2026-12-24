# Compilación privada de Texmates

El servidor de proyectos con enlaces anuncia la compilación remota al entrar
si se inició con `TEXMATES_COMPILER_KEY`. Sin esa variable se conserva BusyTeX.
La variable contiene **la ruta** de la clave privada, nunca su contenido.
La cuenta de Windows que ejecuta Node necesita acceso a `ssh.exe`, a esa clave
y al archivo con la misma ruta más el sufijo `.hosts`.

## Límites de uso compartido

Cada navegador comparte entre sus pestañas un cupo de dos creaciones y doce
trabajos nuevos de LaTeX en los últimos 60 segundos. Solo puede tener un
trabajo propio en espera o en ejecución. Una compilación que termina con
errores también consume cupo. Reutilizar un PDF o sumarse a un trabajo en
curso no consume otro turno del motor. Si se alcanza la cuota individual,
el servidor devuelve HTTP 429 y `Retry-After` con los segundos de espera.

Se mantienen los límites globales de cuatro creaciones y 120 solicitudes de
compilación por minuto, diez proyectos en cola o en ejecución y dos turnos
simultáneos. La cookie de sesión agrupa pestañas; no identifica a una persona
ni da permisos sobre documentos. Distintos perfiles pueden tener distintos
cupos. Los contadores están en memoria y se reinician con el servidor.

## Caché de PDF en memoria

Al pulsar Compilar PDF el servidor verifica el acceso y la versión del
proyecto. Si coinciden, reutiliza la última respuesta exitosa del proyecto
sin ejecutar LaTeX. `X-Texmates-Cache` indica `HIT` o `MISS`. El límite
global de 128 MB cuenta el JSON completo, incluido el PDF en base64 y el log.
No se reserva memoria de antemano. La entrada menos usada recientemente
sale primero y cada entrada caduca tras 30 minutos sin consultas.

La caché se vacía al reiniciar el servidor o instalar paquetes en el motor
de Windows. Al eliminar un proyecto se descarta su entrada. Tras cambiar
manualmente el entorno de la VM, reiniciar Node. Los elementos variables
como la hora de LaTeX reflejan el momento de la compilación original.

## Arranque habitual

1. Verificar que `Texmates-Compiler` esté encendida en Hyper-V.
2. Antes de iniciar Node en la misma sesión de PowerShell, ejecutar:

   ```powershell
   $env:TEXMATES_COMPILER_KEY = "$HOME\.ssh\texmates_vm"
   ```

3. Abrir un proyecto de prueba y pulsar **Compilar PDF**. Debe responder
   `POST /proyectos/<id>/compilar` y aparecer el PDF sin descargar los datos
   de BusyTeX. Si la VM falla, revisar SSH y los límites del trabajo. Para
   volver a la compilación local, iniciar Node sin la variable y recargar.

## Preparación inicial (solo para una VM nueva)

`provision.ps1` presupone Windows Pro con Hyper-V y una VM apagada llamada
`Texmates-Compiler` en `D:\TexmatesVM`, sin adaptadores ni disco de configuración.
Requiere Debian 13 con cloud-init habilitado, OpenSSH, sudo, systemd, Python 3,
pdfLaTeX, BibTeX, los paquetes de idiomas y fuentes del proyecto y el usuario
`compiler` sin privilegios. Reservar la subred interna `192.168.247.0/30`.

Usar una clave Ed25519 exclusiva con comentario `texmates`. Desde PowerShell
como administrador ejecutar en esta carpeta:

```powershell
.\provision.ps1 -PublicKey (Get-Content "$HOME\.ssh\texmates_vm.pub" -Raw).Trim()
```

El script agrega el conmutador interno, carga la configuración y comprueba
que Debian no tenga ruta predeterminada y pueda compilar. Tras la prueba
deshabilita cloud-init, retira el disco de configuración y enciende la VM.
El script no actualiza una VM ya configurada. Para actualizar el compilador,
preparar una VM nueva y validar el cambio antes de reemplazar la anterior.

La clave pública del host se extrae del disco de configuración local. Para
fijarla, verificar su procedencia y guardar, con la cuenta del servidor:

```powershell
$hostKey = (Get-Content D:\TexmatesVM\host.pub -Raw).Trim()
"192.168.247.2 $hostKey" | Set-Content "$HOME\.ssh\texmates_vm.hosts" -Encoding ascii
```

## Límites y permisos

El navegador envía solo la huella de los textos, rutas e identificadores de
imagen. Se admite la sesión de edición o lectura del proyecto y se comprueba
el origen. El servidor compila su propia copia sincronizada. Un 409 indica
que la versión no coincide. Hasta diez proyectos pueden estar en curso o en
cola, dos en ejecución; las peticiones simultáneas de la misma versión del
mismo proyecto comparten el resultado. No se conserva el PDF entre trabajos.

SSH solo permite el comando fijo `run-job`. Cada trabajo recibe un usuario
temporal, red privada sin salida, 128 MiB de espacio temporal, 768 MiB de
memoria y 30 segundos. Los archivos de un proyecto no se montan en Windows.
El compilador admite PDF de hasta 25 MB. Los paquetes deben estar instalados
de antemano en la VM.

### Laboratorio de Windows (fuera del servidor)

En PowerShell 7 x64, con una instalación portátil de confianza preparada con
`paquetes.ps1` y las utilidades de PDF de TeX Live:

```powershell
.\servidor\compiler\probar-windows.ps1 -TexLive D:\texlive -Repeticiones 10
```

La prueba copia TeX Live a una carpeta temporal y crea un AppContainer sin capacidades. Al salir retira el perfil y la copia.
Usa un perfil para los ejemplos básicos. No usar con proyectos reales.
El límite es de 512 MiB, un proceso y 15 segundos por pasada.

Valida el ejemplo universitario y los informes con PNG y JPEG. La opción
`-ProbarFiguraPdf` verifica la conversión de una figura sintética a PNG
dentro de AppContainer y su inclusión con la ruta `.pdf` original.
Con pdfTeX 1.40.29 para Windows el error se reprodujo también fuera del
contenedor con figuras sintéticas. Cambiar la compresión de objetos o
generar la figura como PDF 1.4 no resolvió el cierre `C0000005` al incluir
directamente otro PDF. Por eso el editor de Windows usa `pdftoppm` con
argumentos fijos al subir la figura: primera página, CropBox, lado mayor
de 3508 píxeles. Solo persiste el PNG, sin capas, enlaces ni texto vectorial.
Los límites de 5 MB se aplican tanto a la entrada como a la salida. La ruta
`main.pdf` queda reservada. LaTeX reconoce el formato por el contenido:
`\includegraphics[width=6cm]{ensayo.pdf}` sigue funcionando. La conversión
comparte los dos turnos de compilación, los límites de memoria y tiempo y la
limpieza del motor. Los servidores sin conversor siguen admitiendo PNG y JPEG.

### Paquetes adicionales en Windows

El perfil `universidad` incluye `cm-super` para incrustar las fuentes EC
con codificación T1 sin ejecutar generadores externos. La descarga inicial
de ese paquete fue de unos 62 MiB. `universidad.tex` prueba la cursiva
de 12 puntos (`ecti1200`). Si ya existe una instalación portátil, preparar
el perfil antes de iniciar una nueva sesión:

```powershell
.\servidor\compiler\paquetes.ps1 -TexLive D:\texlive -Perfil universidad
```

`-ProbarPaquetes` habilita la instalación bajo demanda en la **instalación
portátil indicada**. Usar una copia de confianza con el perfil universitario,
`tlmgr` actualizado y GPG en el PATH. Ejecutar de a una prueba por instalación.

```powershell
.\servidor\test\paquetes.test.ps1
.\servidor\compiler\probar-windows.ps1 -TexLive D:\texlive -ProbarPaquetes
```

El laboratorio compila dos documentos con un archivo incluido que solicita
`multirow`, `enumitem`, `mathtools`, `listings` y `pgfplots`. Si pdfLaTeX
informa que falta uno de esos `.sty`, el host ejecuta `paquetes.ps1` con
verificación de firma, sincroniza los cambios y vuelve a compilar. El proceso
aislado nunca ejecuta el instalador. Cada paquete se intenta una sola vez por
documento. Un nombre desconocido, un error de sintaxis o un cierre inesperado
interrumpen la prueba. La segunda compilación usa los paquetes locales.

Con los cinco adicionales ya instalados, agregar `-ProbarRecuperacionLocal`
para quitar `enumitem.sty` solo de la copia temporal y comprobar que se
recupera desde la instalación del host sin descargarlo otra vez.

### Aislamiento y rendimiento

```powershell
.\servidor\compiler\probar-windows.ps1 -TexLive D:\texlive -ProbarAislamiento -Repeticiones 1
```

El ensayo adicional crea diez perfiles distintos. Antes de iniciar cada
proceso, comprueba la identidad del AppContainer, que no tenga capacidades
asignadas y que Windows haya aplicado los límites de un proceso y 512 MiB.
Comprueba un corte a 1 ms, la recuperación, la lectura de un archivo propio
y el bloqueo de dos archivos sintéticos externos.

La preparación incluye perfiles, permisos y archivos de ejemplo. El laboratorio
asigna permisos de lectura y ejecución sobre la carpeta vacía del motor antes
de copiar TeX Live en paralelo. Los archivos heredan esos permisos y las
carpetas de trabajo mantienen permisos independientes. Se comprueban las
reglas de cada perfil sobre `pdflatex.exe` y, con `-ProbarPaquetes`, también
sobre `enumitem.sty`. El tiempo de copia se informa por separado. El tiempo del lote incluye dos pasadas por
informe en cinco tandas de dos. El promedio individual excluye la espera
en cola. Luego se validan las once páginas, el identificador y las diez
referencias de cada informe. El pico de memoria comprometida corresponde
al mayor valor observado en un Job Object individual.

### Controles de recursos

```powershell
.\servidor\compiler\probar-windows.ps1 -TexLive D:\texlive -ProbarRecursos -Repeticiones 1
```

Incluye el ensayo de aislamiento. Compila `test/ResourceProbe.cs` con el
compilador de .NET Framework x64 de Windows. El ejecutable temporal usa el
mismo lanzador y perfil que el primer informe. La prueba exige:

- Conexión TCP desde el host a `1.1.1.1:443` y denegación explícita desde
  AppContainer. Un timeout o un host sin conexión no validan el bloqueo.
- Escritura local permitida y denegada en la raíz del laboratorio, el árbol
  del motor y la carpeta de otro perfil.
- Una solicitud de 96 MiB aceptada con el límite habitual de 512 MiB y
  rechazada con un límite reducido de 64 MiB.
- Interrupción de una escritura gradual de hasta 2 MiB con un umbral de
  prueba de 1 MiB. Los informes siguientes comprueban la recuperación.

En las compilaciones, el supervisor cuenta los tamaños lógicos de los
archivos del directorio de trabajo, incluidos los de entrada. Revisa el
árbol antes de iniciar, en intervalos de unos 10 ms y al terminar cada
pasada. Rechaza puntos de reanálisis y más de 4096 entradas. El umbral
de 128 MiB **puede superarse entre controles**. No garantiza una cuota
física ni cubre otros directorios del perfil. Una escritura rápida puede
terminar antes del siguiente control.

El ensayo usa datos sintéticos y no habilita el motor para documentos
de terceros. Los perfiles y la copia del motor se recrean en cada ensayo.

### Editor y recuperación con carpetas normales

Con el servidor compilado, preparar el cliente de prueba y ejecutar desde la raíz:

```powershell
npm.cmd run build --prefix cliente -- --mode prueba-enlaces --outDir dist-prueba-enlaces-4192
.\servidor\compiler\probar-windows.ps1 -TexLive D:\ruta\al\motor-portatil -EditorLocal Chrome
.\servidor\compiler\probar-windows.ps1 -TexLive D:\ruta\al\motor-portatil -EditorLocal Estabilidad
```

Chrome usa proyectos sintéticos en el puerto 4192. Estabilidad interrumpe un
trabajo, deja un archivo de 129 MiB y verifica la limpieza y 120 compilaciones.
`-ProbarRecursos` incluye una escritura acotada a 160 MiB para medir el exceso
sobre el umbral de 128 MiB. Se exige al menos 1 GiB libre al iniciar cada pasada.

#### Pendiente de la etapa 7.2: prueba de estabilidad de dos horas

- [ ] Antes de cerrar la etapa 7 y distribuir otro instalador, probar la versión
  candidata instalada durante dos horas continuas. Usar proyectos descartables
  y carpetas normales en una instancia separada del servidor público.
- [ ] Simular diez colaboradores, edición simultánea, compilaciones manuales,
  cortes de conexión y reconexiones. Verificar que los cambios se conserven.
- [ ] Registrar al inicio, cada cinco minutos y al finalizar: RAM, CPU, espacio
  temporal, procesos activos, tiempos de compilación y errores.
- [ ] Comparar el consumo en reposo antes y después de la carga. Comprobar que
  no queden procesos ni archivos temporales abandonados. Anotar la versión,
  los resultados y cualquier fallo pendiente.

El ensayo de 120 compilaciones es una prueba corta y no cubre estas dos horas.

### Paquetes bajo demanda en el editor de Windows

Preparar primero el perfil `universidad` (incluye las fuentes CM Super).
El laboratorio requiere `curl.exe` y `tar.exe` de Windows y `gpgv.exe`
de Git para Windows en Program Files. Al pulsar Compilar PDF se revisan
las clases y paquetes declarados y los archivos locales. Si hace falta,
se obtiene el índice de TeX Live del espejo CTAN de Illinois (unos 18 MB
de metadatos iniciales, aparte del presupuesto de paquetes). Se verifica
la firma con el llavero de la instalación y la edición de TeX Live.

El límite automático es 100 000 000 bytes de paquetes comprimidos por
compilación, incluidas las dependencias y hasta cuatro reintentos por
archivos faltantes. Cada lote adicional que supere el límite requiere un
Sí en Windows en la máquina anfitriona. Sin respuesta en 120 segundos
se cancela. El editor muestra la etapa actual y el nombre y tamaño del
paquete durante la descarga. Solo quienes tienen acceso al proyecto pueden
consultar el progreso de la versión en curso.

`%LOCALAPPDATA%\Texmates\texlive-cache` conserva el índice y los archivos
comprimidos. Se comprueba SHA-512 antes de usarlos. La copia temporal de
TeX Live recibe los archivos en `texmf-local`. El editor no ejecuta las
acciones de instalación del catálogo. Se filtran binarios, paquetes de
desarrollo, proveedores ambiguos y paquetes con acciones de instalación.
Para CM Super se admiten solo declaraciones de mapas conocidas y el host
incorpora los mapas T1 y TS1 a la copia temporal.

El índice se revisa al compilar una vez transcurridas 24 horas, sin proceso
permanente. Primero se consulta la suma publicada; solo si cambió se baja
el índice completo. Se conserva la versión previa si falla la actualización.
Los índices firmados anteriores permiten seguir usando versiones descargadas.
No se cambia automáticamente de edición de TeX Live.

El detector reconoce `\IfFileExists` literal y envoltorios sencillos de un
argumento. También interpreta `FALTA: nombre.sty` aunque haya PDF, errores
de archivo ausente y fuentes EC como `ecti1200`. No interpreta macros
arbitrarias ni resuelve todas las familias tipográficas.

Antes de iniciar el ensayo se pueden definir estas variables en PowerShell:

```powershell
$env:TEXMATES_PACKAGE_MB = '2000' # MB decimales; predeterminado 2 GB
$env:TEXMATES_OFFLINE = '1'      # opcional: bloquear descargas del gestor
```

El presupuesto suma los archivos comprimidos persistentes y una estimación
de los archivos instalados en esta sesión según los bloques de TeX Live.
No incluye el motor base, índices ni espacio temporal de extracción. No es
una cuota física. Mantener esta prueba fuera de Internet. El puerto 4193 se
admite como segunda instancia de verificación local, con datos separados.

## Instalador nativo experimental (Windows x64)

Uso interno con documentos sintéticos. Mantener separado del servidor público.
Desde la raíz, con el árbol portátil de TeX Live 2026 preparado, Git para
Windows, Inno Setup 7, Node y los recursos de compilación del cliente:

```powershell
.\instalador\crear.ps1 -TexLiveExperimental D:\ruta\al\motor-portatil
```

El resultado `distribucion\Texmates-Nativo-Lab.exe` incluye Node y el panel.
Durante la instalación se descargan y verifican los paquetes de TeX Live,
PortableGit y 7-Zip para preparar pdfLaTeX, BibTeX, pdftoppm y gpgv.
El empaquetado requiere el catálogo firmado en la caché nativa. Antes de distribuirlo
hay que revisar las licencias, las obligaciones sobre código fuente, las
versiones de las dependencias y la firma de los binarios.

El instalador x64 requiere autorización administrativa para instalar en
`Program Files\TexmatesNativeTest`. Requiere una sesión de escritorio
con Explorer y una única identidad interactiva identificable. El instalador
registra el resultado del auxiliar; el código 42 significa que falló la
preparación del motor. Desinstalar antes de repetir la instalación.

El panel abre la dirección HTTPS de Funnel en 8443 sin elevación. El editor
usa un puerto efímero de loopback. El panel solicita la lista y el borrado por
las tuberías privadas del proceso, sin rutas web ni enlaces de acceso. El nombre
se comprueba en el servidor. La cuota de documentos permite purgar proyectos
y retoma las escrituras cuando el uso queda por debajo del límite. Un error de
disco conserva el bloqueo. Se usa Windows PowerShell de 64 bits con la directiva
RemoteSigned limitada al proceso. El motor de solo lectura se ejecuta desde Program Files.
Cada pasada crea y retira un alias DOS sin letra para que Kpathsea localice
el motor sin enumerar carpetas personales. No se crean discos virtuales.
Los paquetes expandidos y dos carpetas independientes de trabajo se guardan en
`%LOCALAPPDATA%\TexmatesNativeTest\extras-<id>`. Cada carpeta de trabajo tiene
su propio perfil y permisos. Al salir o iniciar después de una interrupción
se espera a los lanzadores y se retiran perfiles y temporales.
Para desinstalar, salir del panel y autorizar el retiro. Los proyectos y
la caché se conservan en `%LOCALAPPDATA%\TexmatesNativeTest`.

El puerto 4193 se reserva para pruebas internas. `node servidor/test/panel-nativo.mjs`
usa el código compilado del repositorio y una carpeta descartable separada
(`ensayo-administracion`) para validar el canal privado y la recuperación de cuota.
Con la edición instalada y el panel cerrado, `node servidor/test/nativo-instalado.mjs`
ejecuta el flujo de Chrome con datos de prueba, solicita `cancel`, termina
abruptamente el proceso Node tras detectar `main.log` y antes del PDF, y vuelve a abrirlo
con el descargador desactivado. La prueba usa solo System32 en PATH para el
servidor instalado. El navegador de prueba se controla desde el repositorio.

Para el ensayo de reinicio, ejecutar `.\servidor\test\reinicio-nativo.ps1 preparar`
con el panel cerrado después de la prueba de Chrome. Reiniciar Windows manualmente
y ejecutar `.\servidor\test\reinicio-nativo.ps1 verificar` sin abrir el panel
ni modificar proyectos entre pasos. Se compara el arranque del sistema y las
huellas de configuración, motor, registro de proyectos e índice. La prueba
abre proyectos sintéticos nuevos con las descargas de paquetes desactivadas.

Pendiente: Windows Home y una PC limpia, interrupciones de la instalación,
cierre abrupto del lanzador de TeX y revisión del auxiliar elevado antes
de usarlo fuera del laboratorio.
