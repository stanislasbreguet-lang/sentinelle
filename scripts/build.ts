// Builds the npm package in dist/: the CLI compiled by tsc, next to the files it reads at run time
// (the collector and the templates), at the same relative paths as in the repository.
//   npm run build   (also run by npm pack and npm publish, through prepack)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dist = path.join(root, 'dist')

fs.rmSync(dist, { recursive: true, force: true })
const tsc = spawnSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' })
if (tsc.status !== 0) process.exit(tsc.status ?? 1)

// The collector is deployed and copied into apps as is: JavaScript, not compiled. Its tests stay out.
const tests = path.join(root, 'collector', 'test')
fs.cpSync(path.join(root, 'collector'), path.join(dist, 'collector'), { recursive: true, filter: (src) => src !== tests && !src.startsWith(tests + path.sep) })
fs.cpSync(path.join(root, 'templates'), path.join(dist, 'templates'), { recursive: true })
fs.chmodSync(path.join(dist, 'bin', 'sentinelle.js'), 0o755)
console.log('dist/ built')
