// After tsdown: copies the skill into dist/skills (stamped with this version,
// plus an errors reference generated from the SDK's error table) and the
// docs site's content into dist/docs, so an agent reads the docs that match
// the installed release.
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ERROR_CODES } from '@next-federation/sdk'

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(pkgDir, '../..')
const dist = join(pkgDir, 'dist')
const { version } = JSON.parse(
  readFileSync(join(pkgDir, 'package.json'), 'utf8')
)

const skillOut = join(dist, 'skills', 'next-federation')
cpSync(join(pkgDir, 'skills', 'next-federation'), skillOut, { recursive: true })
const skillFile = join(skillOut, 'SKILL.md')
writeFileSync(
  skillFile,
  readFileSync(skillFile, 'utf8').replace('__VERSION__', version)
)
const rows = Object.entries(ERROR_CODES).map(
  ([code, { slug, title }]) =>
    `| \`${code}\` | ${title.replaceAll('|', '\\|')} | \`errors/${slug}.md\` |`
)
writeFileSync(
  join(skillOut, 'references', 'errors.md'),
  `# Errors

Every log line and \`NFError\` carries an \`NF-xxx\` code. Read its page before you change code: it says why it happened and how to fix it. Pages are under \`errors/\` in the docs (\`nf_explain_error\` returns one).

| Code | Title | Page |
| --- | --- | --- |
${rows.join('\n')}
`
)

const docsOut = join(dist, 'docs')
mkdirSync(docsOut, { recursive: true })
for (const entry of [
  'index.mdx',
  'architecture.mdx',
  'guides',
  'errors',
  'protocol',
]) {
  cpSync(join(repo, 'docs', entry), join(docsOut, entry), { recursive: true })
}
mkdirSync(join(docsOut, 'api'), { recursive: true })
for (const name of readdirSync(join(repo, 'packages'))) {
  try {
    cpSync(
      join(repo, 'packages', name, 'README.md'),
      join(docsOut, 'api', `${name}.md`)
    )
  } catch {
    // A folder without a README is not a package.
  }
}
