#!/usr/bin/env node
import { runDoctorCli } from './doctor.ts'
import { USAGE, runInitCli } from './init.ts'
import { runMcpServer } from './mcp.ts'

const [command, ...rest] = process.argv.slice(2)
if (command === 'init') process.exitCode = runInitCli(rest)
else if (command === 'doctor') process.exitCode = await runDoctorCli(rest)
else if (command === 'mcp') await runMcpServer()
else {
  process.stdout.write(`${USAGE}\n`)
  process.exitCode = command === undefined || command === '--help' ? 0 : 1
}
