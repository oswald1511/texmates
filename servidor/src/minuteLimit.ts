// Ventana móvil. Las entradas solo se crean al admitir pedidos y caducan
// al minuto; los límites globales acotan la cantidad de navegadores activos.
export function minuteLimit(maximum: number, clock = Date.now) {
  const requests = new Map<string, number[]>()
  return (key: string, admit = () => true) => {
    const now = clock()
    for (const [browser, times] of requests) {
      while (times.length && times[0] <= now - 60_000) times.shift()
      if (!times.length) requests.delete(browser)
    }
    const times = requests.get(key) ?? []
    if (times.length >= maximum) return Math.ceil((times[0] + 60_000 - now) / 1000)
    // Un rechazo global tampoco consume el cupo individual.
    if (!admit()) return -1
    times.push(now)
    requests.set(key, times)
    return 0
  }
}
