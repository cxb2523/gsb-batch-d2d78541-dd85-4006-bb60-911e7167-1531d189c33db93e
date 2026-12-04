import Document, { Head, Html, Main, NextScript } from 'next/document'
import type { DocumentContext, DocumentInitialProps } from 'next/document'
import { inlineSuspenseBoundaries } from '@next-federation/next/pages/server'
import { ARRIVALS_SCRIPT } from 'example-inspect'

export default class StorefrontDocument extends Document {
  // Keeps the server-rendered header in place without JavaScript.
  static override async getInitialProps(
    ctx: DocumentContext
  ): Promise<DocumentInitialProps> {
    const initial = await Document.getInitialProps(ctx)
    return { ...initial, html: inlineSuspenseBoundaries(initial.html) }
  }

  override render() {
    return (
      <Html lang="en">
        <Head>
          {/* Demo only: lets "How is this page built?" tell the first HTML from later parts. */}
          <script dangerouslySetInnerHTML={{ __html: ARRIVALS_SCRIPT }} />
        </Head>
        <body>
          <Main />
          <NextScript />
        </body>
      </Html>
    )
  }
}
