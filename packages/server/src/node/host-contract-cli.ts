#!/usr/bin/env node
import { runHostContractCli } from './check-compat.ts'

process.exitCode = await runHostContractCli(process.argv.slice(2))
