#!/usr/bin/env node
// Scheduled jobs installed by sentinelle 0.3 and earlier run this path: it keeps them working after
// an upgrade, until `sentinelle schedule install` points them at the new entry point.
// Installed package: the compiled CLI in dist/. Git checkout: the TypeScript sources, so it never
// runs a stale build (Node 22.18 or newer).
const installed = import.meta.url.includes('/node_modules/')
await import(installed ? '../dist/bin/sentinelle.js' : './sentinelle.ts')
