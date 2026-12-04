# NF-044: Pages Router `_document` does not keep remote components visible

## Why This Error Occurred

`withNextFederation` found a Pages Router host that imports `@next-federation/next/pages/components` on React 19.2 or later, and its `pages/_document` is missing or does not call `inlineSuspenseBoundaries`.

React can send a finished remote component in a hidden `<div>` and reveal it with an inline script. Without JavaScript, the component never shows, even after its preload was `ready`. The helper moves that content into place on the server, so the build fails instead of shipping hidden navigation.

## Possible Ways to Fix It

- Call the helper in `pages/_document`:

  ```tsx
  import Document from 'next/document'
  import type { DocumentContext } from 'next/document'
  import { inlineSuspenseBoundaries } from '@next-federation/next/pages/server'

  export default class MyDocument extends Document {
    static override async getInitialProps(ctx: DocumentContext) {
      const initial = await Document.getInitialProps(ctx)
      return { ...initial, html: inlineSuspenseBoundaries(initial.html) }
    }
  }
  ```

- If no page server-renders a remote component, turn the check off with `withNextFederation(config, { pagesDocumentCheck: false })`.

## Useful Links

- [Keep server-rendered components visible](../guides/remote-components/preload-and-events.mdx#keep-server-rendered-components-visible-without-javascript)
