---
'@next-federation/react': patch
---

Island stylesheets now follow the island registry's entry lifecycle instead of living for the page's lifetime. Registering an island entry retains every stylesheet href of its envelope in `<head>` (one link per href, however many islands share it), and destroying the entry releases them: a shared href stays while any island still uses it and is removed only when its last user unmounts, including when a detached node is reclaimed by the background sweep. A redeploy swaps the entry atomically, so hrefs the new build no longer references are removed while hrefs it still references keep their links (no refetch or unstyled frame). The same behavior applies on React 18 and 19 and on server-rendered and client-mounted paths; server HTML still emits each stylesheet ahead of the island markup and hydration adopts it without a console error. Duplicate registration or destruction can no longer drift the counts.
