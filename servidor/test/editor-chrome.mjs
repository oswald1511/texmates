import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { join } from 'node:path'

export async function verify(base, restart, extraPackage = false, interrupt = false, guest = base) {
  const browser = await chromium.launch({ channel: 'chrome' })
  let view, downloads = 0, errors = 0, step = 'inicio'
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
  const editor = p => p.locator('.cm-content')
  const contains = (p, text) => p.waitForFunction(t => document.querySelector('.cm-content')?.textContent.includes(t), text)
  const row = (p, name) => p.locator(`.row[title="${name}"] .name`)
  async function open(url, name, width = 1366) {
    const p = await browser.newPage({ viewport: { width, height: 844 } })
    p.setDefaultTimeout(45000)
    p.on('pageerror', () => errors++)
    p.on('console', msg => {
      if (['error','warning'].includes(msg.type()) && !/WebSocket|Failed to load resource|ERR_INTERNET_DISCONNECTED/i.test(msg.text())) {
        console.log('Consola:', msg.type(), msg.text().replace(/https?:\S+/g, '...').slice(0,100))
      }
    })
    p.on('request', r => { if (r.url().includes('/core/busytex/')) downloads++ })
    p.on('response', async r => {
      if (r.url().endsWith('/acceso') && r.status() === 200) view = (await r.json()).view || view
    })
    await p.goto(url)
    if (url === base) {
      await p.getByPlaceholder('Trabajo práctico').fill('Ensayo local')
      await click(p, 'Crear documento')
    }
    await p.fill('#profile-name', name)
    await p.press('#profile-name', 'Enter')
    await editor(p).waitFor()
    assert.deepEqual(await p.evaluate(() => [innerWidth, innerHeight]), [width,844])
    return p
  }
  async function type(p, text, replace = true) {
    await editor(p).focus()
    await p.keyboard.press(replace ? 'Control+a' : 'Control+End')
    await p.keyboard.insertText(text)
  }
  async function compile(p, success = true, bibliography = false) {
    const reply = p.waitForResponse(r => r.url().endsWith('/compilar'), { timeout: 80000 })
    const start = Date.now()
    await click(p, 'Compilar PDF')
    const r = await reply
    assert.equal(r.status(), 200)
    const result = await r.json()
    console.log('Compilación', Date.now() - start, 'ms', result.success, result.pdf?.length || 0)
    if (result.success !== success) console.log(result.log.slice(-350))
    assert.equal(result.success, success)
    if (success) assert.ok(result.pdf.startsWith('JVBERi0'))
    if (bibliography) {
      assert.match(result.log,/main\.bbl/)
      assert.doesNotMatch(result.log,/Citation .* undefined/)
    }
    return result.pdf
  }
  const sample = text => `\\documentclass{article}
\\usepackage[spanish]{babel}
\\usepackage{graphicx}
\\begin{document}
${text}
\\end{document}`
  try {
    const a = await open(base,'Ana')
    const link = a.url()
    assert.equal(new URL(link).origin,guest)
    const reader = await open(guest + view,'Leo',390)
    const b = await open(link,'Beto')
    step = 'opciones del proyecto, tema y cursor en la primera línea'
    await a.locator('.share-links').waitFor()
    assert.equal(await reader.locator('.project-menu').count(),0,'menú visible en lectura')
    assert.equal(await a.locator('.toolbar-left .share-links + .theme-toggle').count(),1,'posición del tema')
    assert.equal(await a.getByText('Figuras PDF:',{exact:false}).count(),0,'aviso de figuras')
    await a.locator('.file-title').click()
    assert.equal(await a.locator('dialog[open]').count(),0)
    await a.locator('.project-menu summary').click()
    assert.equal(await a.locator('dialog[open]').count(),0)
    await click(a,'Eliminar proyecto')
    assert.ok(await a.getByRole('button',{name:'Eliminar definitivamente'}).isDisabled())
    await click(a,'Cancelar')
    await editor(b).focus()
    await b.keyboard.press('Control+Home')
    await b.keyboard.press('ArrowRight')
    const label = a.locator('.cm-line:first-child [aria-label="Cursor de Beto"] > span:last-child').first()
    await label.waitFor()
    assert.ok(await label.evaluate(el => el.getBoundingClientRect().top >= el.closest('.cm-scroller').getBoundingClientRect().top))
    if (process.env.TEXMATES_QA_DIR) await a.screenshot({
      path: join(process.env.TEXMATES_QA_DIR,'qa-primera-linea.png'),
      clip: { x:0, y:0, width:900, height:210 },
    })
    step = 'compilación nativa y lectura'
    await type(a, sample('Física') + '\n% prueba')
    await contains(reader,'Física')
    const original = await compile(a)
    await a.locator('canvas').first().waitFor()
    await compile(reader)
    assert.equal(await editor(reader).getAttribute('contenteditable'), 'false')
    assert.equal(await reader.evaluate(() => new Promise(resolve => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/proyectos/${location.pathname.split('/').pop()}/sync`)
      ws.onopen = () => { ws.close(); resolve(false) }
      ws.onerror = () => resolve(true)
    })), true)
    step = 'edición y cursor'
    await contains(b,'prueba')
    await type(b,' Beto',false)
    await contains(a,'Beto')
    await a.locator('[aria-label="Cursor de Beto"]').first().waitFor({ state: 'attached' })
    await Promise.all([type(a,' Uno',false), type(b,' Dos',false)])
    const converge = async (left,right) => {
      for (const p of [a,b]) {
        await contains(p,left)
        await contains(p,right)
      }
      const extract = p => editor(p).evaluate(el => {
        const copy = el.cloneNode(true)
        copy.querySelectorAll('[aria-label^="Cursor de "]').forEach(c => c.remove())
        return copy.textContent
      })
      assert.equal(await extract(a),await extract(b))
    }
    await converge('Uno','Dos')
    step = 'reconexión'
    await a.context().setOffline(true)
    await Promise.all([type(a,' Tres',false),type(b,' Cuatro',false)])
    await a.context().setOffline(false)
    await converge('Tres','Cuatro')
    if (new URL(base).port === '4192') {
      step = 'borrador tras cerrar sin conexión'
      const clean = p => p.waitForFunction(() =>
        !Object.keys(localStorage).some(k => k.startsWith('texmates-draft:')))
      await clean(a)
      await a.context().setOffline(true)
      await a.getByText(/Reconectando al documento/).waitFor()
      await type(a,' SinRed',false)
      await a.getByText(/Cambios pendientes/).waitFor()
      if (process.env.TEXMATES_QA_DIR) await a.screenshot({
        path: join(process.env.TEXMATES_QA_DIR,'qa-pendiente.png'),
        clip: { x:0, y:0, width:900, height:210 },
      })
      assert.ok(await a.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('texmates-draft:'))))
      await a.goto('about:blank')
      await type(b,' ConRed',false)
      await contains(reader,'ConRed')
      await a.context().setOffline(false)
      await a.goto(link)
      await converge('SinRed','ConRed')
      await clean(a)
      await contains(reader,'SinRed')
      await clean(reader)
      console.log('Borrador recuperado y retirado después de la confirmación del servidor')
      step = 'límite por navegador'
      const admitted = await reader.evaluate(async () => {
        const sockets = []
        try {
          for (let i=0; i<11; i++) {
            const socket = new WebSocket(`ws://${location.host}/proyectos/${location.pathname.split('/').pop()}/lectura`)
            sockets.push(socket)
            const opened = await new Promise(resolve => {
              socket.onopen = () => resolve(true)
              socket.onerror = () => resolve(false)
            })
            if (!opened) return i
          }
          return 11
        } finally { for (const socket of sockets) socket.close() }
      })
      assert.equal(admitted,10)
      step = 'reinicio del anfitrión con editores abiertos'
      await restart()
      await a.getByText(/Reconectando al documento/).waitFor()
      await Promise.all([type(a,' AlVolver',false),type(b,' OtroCambio',false)])
      await converge('AlVolver','OtroCambio')
      await contains(reader,'AlVolver')
      await Promise.all([clean(a),clean(b)])
      console.log('Límite por navegador, reinicio con cambios pendientes y reconexión sin recargar correctos')
      step = 'reanudación tras salto del reloj'
      await a.evaluate(() => {
        const now = Date.now
        Date.now = () => now() + 600_000
      })
      await a.getByText(/Reconectando al documento/).waitFor()
      await type(a,' Reanudado',false)
      await contains(b,'Reanudado')
      await clean(a)
      console.log('Recuperación tras salto de diez minutos del reloj del editor')
    }
    await b.reload()
    await contains(b,'Cuatro')
    if (process.env.TEXMATES_QA_DIR) {
      for (const [i,p] of [a,b].entries()) await p.screenshot({
        path: join(process.env.TEXMATES_QA_DIR, `qa-win-editor${i}.png`),
        clip: { x: 220, y: 80, width: 650, height: 254 },
      })
    }
    console.log('Colaboración, lector móvil, cursor, reconexión y recarga correctos')
    step = 'dos proyectos concurrentes'
    const other = await open(base,'Otro')
    await type(other,sample('Otro proyecto'))
    const [first, second] = await Promise.all([compile(a),compile(other)])
    assert.notEqual(first,second)
    step = 'BibTeX'
    await row(other,'referencias.bib').click()
    await type(other,'@book{prueba,author={Ana Perez},title={Ensayo},publisher={FIUBA},year={2026}}')
    await row(other,'main.tex').click()
    await type(other,sample('Ver \\cite{prueba}.\n\\bibliographystyle{plain}\n\\bibliography{referencias}'))
    await compile(other,true,true)
    console.log('BibTeX y citas resueltas')
    if (!interrupt) await other.close()
    step = 'imagen y subarchivo'
    const png = Buffer.from(await a.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = c.height = 50
      c.getContext('2d').fillRect(0,0,50,50)
      return c.toDataURL().split(',')[1]
    }), 'base64')
    await a.locator('input[type=file]').setInputFiles({ name:'grafico.png', mimeType:'image/png', buffer:png })
    await row(a,'grafico.png').waitFor()
    await click(a,'Nuevo archivo')
    await a.fill('#entry-name','otro.tex')
    await a.press('#entry-name','Enter')
    await row(a,'otro.tex').click()
    await type(a,'Texto de ejemplo\n\\includegraphics{grafico.png}')
    await row(a,'main.tex').click()
    const main = sample('\\input{otro}')
    await type(a,extraPackage ? main.replace('\\begin{document}', '\\usepackage{cancel}\n\\begin{document}$\\cancel{x}$') : main)
    await compile(a)
    step = 'navegación de errores'
    await row(a,'otro.tex').click()
    await type(a,'Texto de ejemplo\n\\inexistente')
    await compile(a,false)
    await a.locator('.issue:enabled').first().click()
    assert.match((await a.locator('.cm-activeLine').allTextContents()).join(''),/inexistente/)
    await type(a,'Restaurado\n\\includegraphics{grafico.png}')
    await compile(a)
    console.log('Imagen, archivo incluido y salto a línea 2 correctos')
    step = 'figura PDF convertida en el contenedor'
    assert.match(await a.locator('input[type=file]').getAttribute('accept'),/\.pdf/)
    const postFigure = (page, bytes) => page.evaluate(async payload => {
      const r = await fetch(`/proyectos/${location.pathname.split('/').pop()}/imagenes`,{
        method:'POST', headers:{ Authorization:`Bearer ${location.hash.slice(1)}`, 'Content-Type':'application/pdf' },
        body:payload,
      })
      return r.status
    },bytes)
    assert.equal(await postFigure(reader,'prueba'),403)
    assert.equal(await postFigure(a,'prueba'),415)
    assert.equal(await postFigure(a,'%PDF-1.4\nincompleto\n%%EOF'),422)
    const uploaded = a.waitForResponse(r => r.url().endsWith('/imagenes') && r.request().method() === 'POST')
    await a.locator('input[type=file]').setInputFiles({
      name:'ensayo.pdf', mimeType:'application/pdf', buffer:Buffer.from(original,'base64'),
    })
    const upload = await uploaded
    assert.equal(upload.status(),201)
    assert.match((await upload.json()).id,/\.png$/)
    await row(a,'ensayo.pdf').click()
    const image = a.locator('dialog[open] img')
    await image.evaluate(el => el.decode())
    assert.equal(await image.evaluate(el => Math.max(el.naturalWidth,el.naturalHeight)),3508)
    if (process.env.TEXMATES_QA_DIR) await a.screenshot({
      path: join(process.env.TEXMATES_QA_DIR,'qa-win-figura.png'),
    })
    await a.keyboard.press('Escape')
    await row(a,'otro.tex').click()
    await type(a,'Figura convertida\n\\includegraphics[width=3cm]{ensayo.pdf}')
    await compile(a)
    console.log('Primera página como PNG, 3508 px y ruta .pdf conservada')
    step = 'reinicio y diez usuarios'
    await Promise.all([a.close(),b.close(),reader.close()])
    if (interrupt) {
      await type(other,sample(String.raw`\newcount\n \loop\advance\n by1\ifnum\n<20000000\repeat Fin.`))
      await click(other,'Compilar PDF')
    }
    await restart()
    if (interrupt) await other.close()
    const pages = await Promise.all(Array.from({ length:10 }, (_,i) => open(link,`Editor ${i}`)))
    await Promise.all(pages.map(p => contains(p,'input')))
    const pdfs = await Promise.all(pages.map(p => compile(p)))
    assert.equal(new Set(pdfs).size,1)
    if (new URL(base).port === '4192') {
      step = 'límites del anfitrión'
      const create = p => p.evaluate(async () =>
        (await fetch('/proyectos',{method:'POST',body:'Prueba de cupo'})).status)
      const [one,two,three] = pages
      assert.equal(await create(one),201)
      assert.equal(await create(one),201)
      assert.equal(await create(one),429)
      assert.equal(await create(two),201)
      assert.equal(await create(two),201)
      assert.equal(await create(three),429)
      // Empezar con contadores vacíos, independientemente de cuál de los diez
      // editores inició el trabajo compartido.
      await restart()
      await one.getByText(/Reconectando al documento/).waitFor({state:'hidden'})
      for (let i=0;i<12;i++) {
        await type(one,sample(`Cupo ${i}`))
        await compile(one)
      }
      await compile(one)
      await type(one,sample('Otro turno'))
      await contains(two,'Otro turno')
      const blocked = one.waitForResponse(r=>r.url().endsWith('/compilar'))
      await click(one,'Compilar PDF')
      const result = await blocked
      assert.equal(result.status(),429)
      assert.ok(Number(result.headers()['retry-after'])>0)
      await compile(two)
      console.log('Cuotas de creación, 12 trabajos, caché y turno de otro navegador correctos')
    }
    assert.equal(downloads,0)
    assert.equal(errors,0)
    console.log('Reinicio, 10 editores, PDF compartido, cero descargas de BusyTeX y cero excepciones')
  } catch (e) {
    throw new Error(`${step}: ${e.message.split('\n')[0].replace(/https?:\S+/g,'...')}`)
  } finally { await browser.close() }
}
