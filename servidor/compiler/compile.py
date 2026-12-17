"""Protocolo interno: un proyecto JSON por stdin, resultado JSON por stdout."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def fail(message):
    return {"success": False, "log": message}


def compile_project():
    files = json.loads(sys.stdin.buffer.read(40_000_001))
    if not isinstance(files, dict) or not 1 <= len(files) <= 500 or "main.tex" not in files:
        return fail("Proyecto inválido.")
    for name, value in files.items():
        if (len(name) > 240 or re.search(r'[\\:*?"<>|\x00-\x1f]', name)
                or any(p in ("", ".", "..") for p in name.split("/"))):
            return fail("Ruta inválida.")
        path = Path(name)
        if path.suffix.lower() in (".jpg", ".jpeg", ".png"):
            data = base64.b64decode(value, validate=True)
        elif path.suffix.lower() in (".tex", ".bib", ".bst", ".sty", ".cls", ".txt", ".cfg", ".def"):
            data = value.encode("utf-8")
        else:
            return fail("Tipo de archivo inválido.")
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as target:
            target.write(data)

    env = dict(PATH="/usr/bin:/bin", HOME=os.getcwd(), LANG="C.UTF-8",
               openin_any="p", openout_any="p", MKTEXPK="0", MKTEXTFM="0")
    latex = ["pdflatex", "-no-shell-escape", "-halt-on-error",
             "-interaction=nonstopmode", "-file-line-error", "main.tex"]
    log = ""
    for step in range(3):
        result = subprocess.run(latex, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if not Path("main.log").is_file():
            return fail("No se pudo iniciar pdfLaTeX.")
        log = Path("main.log").read_text(errors="replace")
        if result.returncode:
            return fail(log[:1_000_000])
        if step == 0 and Path("main.aux").exists() and b"\\bibdata{" in Path("main.aux").read_bytes():
            bib = subprocess.run(["bibtex", "main"], env=env, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if bib.returncode:
                return fail(Path("main.blg").read_text(errors="replace")[:1_000_000])
        elif not re.search(r"Rerun|undefined (references|citations)|Citation .* undefined", log) and not (
                step == 0 and Path("main.toc").exists()):
            break
    pdf = Path("main.pdf")
    if not pdf.is_file() or pdf.stat().st_size > 25_000_000:
        return fail("No se generó un PDF o superó los 25 MB.")
    return {"success": True, "log": log[:1_000_000],
            "pdf": base64.b64encode(pdf.read_bytes()).decode("ascii")}


try:
    with tempfile.TemporaryDirectory(dir="/tmp") as directory:
        os.chdir(directory)
        result = compile_project()
except (OSError, ValueError, TypeError, AttributeError):
    result = fail("No se pudo preparar el proyecto o se superó un límite de compilación.")
json.dump(result, sys.stdout, ensure_ascii=False)
