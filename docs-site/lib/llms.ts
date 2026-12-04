import { source } from '@/lib/source'
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from '@/lib/seo'

// Sections in the order of the site's sidebar.
const SECTIONS: Array<[string, string]> = [
  ['', 'Overview'],
  ['getting-started', 'Getting Started'],
  ['guides', 'Guides'],
  ['remote-components', 'Remote Components'],
  ['deployment', 'Deployment'],
  ['api', 'API Reference'],
  ['errors', 'Errors'],
  ['protocol', 'Protocol'],
]

type DocsPage = ReturnType<typeof source.getPages>[number]

const sectionOf = (page: DocsPage): string =>
  page.slugs.length > 1 || SECTIONS.some(([key]) => key === page.slugs[0])
    ? (page.slugs[0] ?? '')
    : ''

function grouped(): Array<[string, DocsPage[]]> {
  const pages = source.getPages()
  return SECTIONS.map(([key, title]): [string, DocsPage[]] => [
    title,
    pages.filter((p) => sectionOf(p) === key),
  ]).filter(([, list]) => list.length > 0)
}

const text = (body: string) =>
  new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })

/** https://llmstxt.org: the site's pages, one link each, by section. */
export function llmsIndex(): Response {
  const lines = [
    `# ${SITE_NAME}`,
    '',
    `> ${SITE_DESCRIPTION}`,
    '',
    `Every page in one file: ${SITE_URL}/llms-full.txt. For docs that match your installed release, run \`npx -p @next-federation/agents nf-agents init\`.`,
  ]
  for (const [title, pages] of grouped()) {
    lines.push('', `## ${title}`, '')
    for (const page of pages) {
      const description = page.data.description
        ? `: ${page.data.description}`
        : ''
      lines.push(`- [${page.data.title}](${SITE_URL}${page.url})${description}`)
    }
  }
  return text(`${lines.join('\n')}\n`)
}

/** Every page's Markdown source, without frontmatter, under its title and URL. */
export async function llmsFull(): Promise<Response> {
  const parts = [`# ${SITE_NAME}\n\n> ${SITE_DESCRIPTION}\n`]
  for (const [, pages] of grouped()) {
    for (const page of pages) {
      const raw = await page.data.getText('raw')
      const body = raw.replace(/^---\n[\s\S]*?\n---\n/, '').trim()
      parts.push(
        `# ${page.data.title}\n\nURL: ${SITE_URL}${page.url}\n\n${body.replace(/^# .*\n+/, '')}\n`
      )
    }
  }
  return text(parts.join('\n---\n\n'))
}
