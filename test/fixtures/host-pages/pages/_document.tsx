import Document from 'next/document'
import type { DocumentContext, DocumentInitialProps } from 'next/document'
import { inlineSuspenseBoundaries } from '@next-federation/next/pages/server'

// Keeps server-rendered remote components in place on large pages, without
// JavaScript (React 19.2+ would hold their boundaries back in hidden divs).
export default class HostDocument extends Document {
  static override async getInitialProps(
    ctx: DocumentContext
  ): Promise<DocumentInitialProps> {
    const initial = await Document.getInitialProps(ctx)
    return { ...initial, html: inlineSuspenseBoundaries(initial.html) }
  }
}
