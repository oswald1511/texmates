# texmates

Editor colaborativo de LaTeX. Para trabajar en Windows con PowerShell:

1. Instalar dependencias una sola vez:
   ```powershell
   npm install --prefix servidor
   npm install --prefix cliente
   npm run preparar:busytex --prefix cliente
   ```
   El último paso descarga los recursos de BusyTeX (aprox. 498 MiB) y el
   soporte de español de Babel a `cliente/public/core/busytex/`. No se suben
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

### Instancia local de prueba

Ejecutá `.\iniciar.ps1 -Prueba` y abrí <http://127.0.0.1:4174>. Puede
funcionar en paralelo con la instancia habitual: usa el puerto interno `3002`
y guarda sus documentos en `servidor/datos/prueba/` (ignorado por Git).
El cliente y el servidor escuchan solo en esta PC. Este modo es para
pruebas locales y no configura acceso desde internet.

En la pantalla de acceso, pegá el código de `servidor/datos/invitacion-prueba.txt`.
El archivo es local y queda fuera de Git. La invitación vence dos horas después
del arranque; reiniciar la instancia genera otra e invalida la anterior.
Es una invitación a toda la instancia de prueba, no a un documento específico.

### Compilación

La compilación se hace en el navegador con pdfLaTeX (BusyTeX), solo al pulsar
**Compilar PDF**. El paquete `texlyre-busytex` se distribuye bajo
[AGPL-3.0-or-later](https://github.com/TeXlyre/texlyre-busytex/blob/main/LICENSE).
El soporte de español de
[Babel-Spanish](https://ctan.org/pkg/babel-spanish) se distribuye bajo
LPPL 1.3 o posterior.
