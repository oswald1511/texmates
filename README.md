# Texmates

Editor de LaTeX para escribir en equipo en tiempo real y generar PDF desde el navegador. Una persona inicia el servidor en su PC y las demás entran con un enlace.

## Descargar para Windows

[**Descargar Texmates para Windows 11 (64 bits)**](https://github.com/oswald1511/texmates/releases/download/v0.1.0-beta.1/Texmates-Setup.exe)

## Instalar

1. Abrí **Texmates-Setup.exe** y seguí el asistente. Si Windows te pide permiso para instalar Tailscale, aceptá.
2. Iniciá sesión en Tailscale y confirmá la conexión de tu PC. Cuando veas **Instalación completada**, presioná una tecla para cerrar el asistente.

## Activar Tailscale Funnel

3. Abrí **Iniciar Texmates** desde el escritorio o el menú Inicio.
4. Si la consola muestra un enlace de Tailscale, abrilo y elegí **Enable Funnel** para autorizar el acceso desde Internet.
5. Cuando veas **TEXMATES ONLINE**, el servidor está listo. Dejá la ventana abierta.

## Volver a iniciar el servidor

Cada vez que quieras usarlo, abrí **Iniciar Texmates.bat** o su acceso directo. Para detenerlo, presioná **Ctrl+C**.

Los documentos y sus permisos se guardan en `%LOCALAPPDATA%\Texmates\datos`.

### Panel de escritorio (en desarrollo)

El instalador compilado desde el código actual abre el panel de Texmates
desde los accesos directos. La descarga `v0.1.0-beta.1` todavía usa la consola.

Al iniciar el panel, autorizá Tailscale si te lo pide. Cuando aparezca
**Compartiendo**, se abrirá el editor en el navegador. Compartí el enlace
de edición o lectura desde cada proyecto.

Podés cerrar el navegador y minimizar o cerrar el panel sin desconectar a
tus compañeros. Para volver, hacé doble clic en el ícono junto al reloj
o buscá Texmates en los íconos ocultos. **Detener y salir** cierra el
servidor y desconecta a quienes estén trabajando.
