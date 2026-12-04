import type { GetServerSideProps } from 'next'
import { getComponentDescriptor } from '@next-federation/next/pages/server'
import type { RemoteComponentDescriptor } from '@next-federation/next/pages/server'
import { componentsFederation } from '../../lib/components'
import { HostProviders } from '../../lib/HostProviders'
import { RemoteCounter } from '../../lib/RemoteCounter'

// A preloaded remote component of about 1 kB on a page of about 20 kB: React
// holds its finished boundary back in a hidden div, and the host's
// _document (inlineSuspenseBoundaries) moves it back into place.
type Props = { descriptor: RemoteComponentDescriptor | null }

export const getServerSideProps: GetServerSideProps<Props> = async () => {
  const descriptor = await getComponentDescriptor(
    componentsFederation,
    'components'
  )
  await RemoteCounter.preload(descriptor)
  return { props: { descriptor } }
}

export default function Large({ descriptor }: Props) {
  return (
    <main>
      <HostProviders value="from-pages-host">
        <RemoteCounter descriptor={descriptor} start={1} links={30} />
      </HostProviders>
      <p>{'Host content. '.repeat(1500)}</p>
    </main>
  )
}
