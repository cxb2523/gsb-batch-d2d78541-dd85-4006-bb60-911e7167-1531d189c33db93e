export {
  ASSETS_DIR,
  DOCS_DIR,
  SKILL_DIR,
  explainError,
  listDocs,
  packageVersion,
  readDoc,
  searchDocs,
} from './docs.ts'
export type { DocHit } from './docs.ts'
export { formatFindings, runDoctor, runDoctorCli } from './doctor.ts'
export type { Finding, Severity } from './doctor.ts'
export { SKILL_TARGETS, initAgents, runInitCli } from './init.ts'
export type { InitOptions, InitResult, SkillTarget } from './init.ts'
export { TOOLS, handleMessage, runMcpServer } from './mcp.ts'
