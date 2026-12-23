# Texmates Nativo · prueba en Windows 11 x64

**Usá documentos descartables y compartilos solo con personas de confianza.**
Esta versión experimental se probó en Windows 11 Pro. La compatibilidad con
Home y el primer inicio en una PC limpia están en evaluación.

## Para quien presta la laptop

1. Necesitás Internet, permisos para instalar programas y, por precaución,
   3 GB libres. Descargá **Texmates-Nativo-Lab.exe** desde esta publicación.
   No necesitás cuenta de GitHub, Git, una máquina virtual ni instalar LaTeX.
2. El instalador todavía no tiene firma digital. Si Windows lo bloquea, frená
   la prueba y anotá el mensaje. No desactives las protecciones del equipo.
3. Ejecutá el instalador. Windows pedirá permiso para instalar el motor protegido. Las compilaciones usan dos carpetas temporales. La descarga puede tardar varios
   minutos: se verifican 135 paquetes de TeX Live, PortableGit y el extractor
   temporal de 7-Zip. Se conservan los componentes necesarios en la PC.
4. En Inicio, abrí **Texmates Nativo** como usuario normal. Para compartir,
   el programa descarga Tailscale si falta. Aceptá su instalación si estás
   de acuerdo, iniciá sesión en Tailscale y autorizá Funnel desde el panel.
   Esto publica el editor en Internet por HTTPS en el puerto 8443. Cualquiera
   con la dirección de inicio puede crear proyectos y compilar en tu PC.
   En la ventana de Windows, **Administrar proyectos** muestra los proyectos
   del anfitrión y el espacio ocupado. La lista no se publica en el navegador.
   Para eliminar un proyecto, seleccionalo y escribí su nombre exacto. Se
   eliminan también los archivos y el historial. Si se alcanza la cuota de
   documentos, liberá espacio desde este panel y recargá el editor.
5. Cuando se abra el navegador, creá un documento y pulsá **Compilar PDF**.
   Desde el editor, mandale el enlace de edición a un compañero por privado.
   Probá también el enlace de lectura en una ventana privada.
6. Escriban los dos y comprueben que ven los cambios. Cerrá tu navegador:
   tu compañero debería seguir conectado. Para apagar el servidor usá
   **Detener y salir** desde el icono junto al reloj. Mientras compartís,
   mantené la laptop encendida, conectada y sin suspender.

Solo el anfitrión necesita cuenta de Tailscale. Los invitados entran con el
navegador. Quien tenga el enlace tendrá el permiso que otorga ese enlace.

## Si algo falla

Anotá la edición de Windows, el paso y el mensaje exacto, ocultando nombres,
enlaces, códigos y datos personales. Si falla la descarga, puede que CTAN
haya reemplazado algún paquete: el instalador rechaza archivos que cambiaron.
Informá el nombre del paquete que figura en
`C:\Program Files\TexmatesNativeTest\motor\fallo-motor.txt`, si existe.

Para retirar la prueba, detené Texmates y desinstalá **Texmates Nativo
(laboratorio)** desde Configuración → Aplicaciones. Los proyectos y la
caché quedan en `%LOCALAPPDATA%\TexmatesNativeTest`. Tailscale se administra
por separado. No elimines una instalación que ya usabas para otra cosa.
