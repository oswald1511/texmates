# texmates

Editor colaborativo de LaTeX. Para trabajar en Windows con PowerShell:

1. Instalar dependencias una sola vez:
   ```powershell
   npm install --prefix servidor
   npm install --prefix cliente
   ```
2. Desde la carpeta raíz, iniciar todo:
   ```powershell
   .\iniciar.ps1
   ```
3. Abrir <http://localhost:4173>. El servidor escucha en `localhost:3001`.
   Para detener ambos procesos, presionar `Ctrl+C` en esa misma terminal.

El script no borra documentos ni detiene otros procesos. Si `3001` o `4173`
está ocupado, avisa antes de arrancar. Los documentos se conservan en
`servidor/automerge-repo-data/`, que no se sube a Git.
