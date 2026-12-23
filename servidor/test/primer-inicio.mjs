import assert from 'node:assert/strict'
import { authorization, publicOrigin } from '../../instalador/funnel-nativo.mjs'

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
