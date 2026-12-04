#!/usr/bin/env node
import { runCheckCompatCli } from './check-compat.ts'

process.exitCode = await runCheckCompatCli(process.argv.slice(2))
