#!/usr/bin/env node
import { runDoctorCli } from './doctor.ts'

process.exitCode = await runDoctorCli(process.argv.slice(2))
