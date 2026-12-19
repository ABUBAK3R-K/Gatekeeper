// Run workerd's test command twice over the same private SQLite directory. No HTTP listener.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const binary = require('workerd').default
const dir = mkdtempSync(join(tmpdir(),'gatekeeper-workerd-'))
try {
  mkdirSync(join(dir,'data'))
  copyFileSync(new URL('./policy.capnp',import.meta.url),join(dir,'policy.capnp'))
  for (const [source,target] of [
    ['../../apps/gateway/src/policy-state.ts','policy-state.js'],
    ['../../packages/core/src/token-bucket.ts','token-bucket.js'],
  ]) {
    const code = readFileSync(new URL(source,import.meta.url),'utf8')
    const compiled = ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}})
    writeFileSync(join(dir,target),compiled.outputText)
  }
  const entry = readFileSync(new URL('./policy-worker.mjs',import.meta.url),'utf8')
  for (const expected of [100,0]) {
    writeFileSync(join(dir,'entry.js'),`const EXPECTED_ADMISSIONS = ${expected};\n` + entry)
    execFileSync(binary,['test','--experimental','policy.capnp'],{cwd:dir,stdio:'inherit',timeout:90000})
  }
} finally { rmSync(dir,{recursive:true,force:true}) }
