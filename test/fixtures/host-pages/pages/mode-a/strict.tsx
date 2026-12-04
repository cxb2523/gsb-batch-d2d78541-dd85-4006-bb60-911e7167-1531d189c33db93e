import type { GetServerSideProps } from 'next'
import { getComponentDescriptor } from '@next-federation/next/pages/server'
import type { RemoteComponentDescriptor } from '@next-federation/next/pages/server'
import { componentsFederation } from '../../lib/components'
import { HostProviders } from '../../lib/HostProviders'
import { RemoteCounter } from '../../lib/RemoteCounter'

// The strict policy: render the remote only for a build fetched now and
// verified for server rendering, else omit it and mark the page no-store.
// /mode-a/strict?remote=components|unsigned|down
const REMOTES = ['components', 'unsigned', 'down']

type Props = { descriptor: RemoteComponentDescriptor | null; failure: string }

export const getServerSideProps: GetServerSideProps<Props> = async ({
  query,
  res,
}) => {
  const remote = String(query.remote ?? '')
  if (!REMOTES.includes(remote)) return { notFound: true }
  const result = await getComponentDescriptor(componentsFederation, remote, {
    strict: true,
  })
  if (!result.ok) {
    res.setHeader('Cache-Control', 'no-store')
    return {
      props: { descriptor: null, failure: `${result.reason} ${result.code}` },
    }
  }
  await RemoteCounter.preload(result.descriptor, { timeoutMs: 5000 })
  return { props: { descriptor: result.descriptor, failure: '' } }
}

export default function Strict({ descriptor, failure }: Props) {
  return (
    <main>
      <p data-testid="strict-failure">{failure || 'none'}</p>
      {descriptor ? (
        <HostProviders value="from-pages-host">
          <RemoteCounter descriptor={descriptor} start={1} />
        </HostProviders>
      ) : null}
    </main>
  )
}
