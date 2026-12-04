#!/usr/bin/env node
import { main } from '../src/cli.ts'

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`sentinelle: ${(err as Error).message}`)
  process.exitCode = 1
})
