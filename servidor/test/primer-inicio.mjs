import assert from 'node:assert/strict'
import { authorization, publicOrigin, share } from '../../instalador/funnel-nativo.mjs'

const signal = new AbortController().signal
const url = 'https://login.tailscale.com/a/demo'
assert.equal(authorization('\t'+url),url)
for (const invalid of ['http://login.tailscale.com/a','https://login.tailscale.com.example.org/a','https://login.tailscale.com@otro.com/a']) {
  assert.equal(authorization(invalid),undefined)
}
let attempts = 0
const read = async mode => mode ? null : attempts
  ? {BackendState:'Running',Self:{DNSName:'demo.example.ts.net.'}}
  : {BackendState:'NeedsLogin'}
for (let i=0;i<2;i++) {
  assert.equal(await publicOrigin(signal,read,async () => attempts++),'https://demo.example.ts.net:8443')
}
assert.equal(attempts,1)
await assert.rejects(publicOrigin(signal,mode => mode ? {TCP:{8443:{}}} : read()),/8443/)
console.log('OK: autenticación inicial, reutilización, enlaces y puerto ocupado.')

const origin = 'https://demo.example.ts.net:8443'
let launches = 0, checks = 0
const pauses = []
await share({},origin,new Promise(()=>{}),async (_,address,closed,ready) => {
  assert.equal(address,origin)
  ready()
  if (++launches === 1) throw Error('Corte')
},async () => {
  if (++checks === 1) throw Error('Sin red')
  return checks === 2 ? 'https://otro.example.ts.net:8443' : origin
},async ms => { pauses.push(ms); if (pauses.length>3) throw Error('Reintento inesperado') })
assert.deepEqual(pauses,[2000,4000,8000])
assert.equal(launches,2)
assert.equal(checks,3)
console.log('OK: corte, espera y recuperación únicamente en el origen inicial.')
