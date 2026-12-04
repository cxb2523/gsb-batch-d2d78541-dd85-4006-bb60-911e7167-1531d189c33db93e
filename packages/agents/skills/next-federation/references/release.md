# Release a remote

Docs: `guides/remote-components/releasing.mdx`.

Hosts follow the signed pointer `/_nf/components.json` on their next uncached request, with no host deploy.

1. **Each host build** writes its contract from what it installs:
   `nf-host-contract --host content --ssr --expose navigation:./Header --shared react --shared react-dom --shared @acme/ui --out host-contract.json`
   (`--shared name@version` for a module that is not an installed package).
2. **Publish** the immutable build to `/b/<id>/` with `Cache-Control: public, max-age=31536000, immutable`.
3. **Check** it against every host:
   `nf-check-compat --descriptor https://nav-assets.example.com/b/<id>/nf-components.json --remote navigation --contract content.json --contract account.json --public-key navigation-public.jwk.json`
   Exit 1 means do not promote: an unsigned or unverified build, a missing expose (`NF-043`), a shared range that rejects a host version (`NF-036`), or no server code for a server-rendering host.
4. **Move the pointer** by replacing `/_nf/components.json` atomically, served `Cache-Control: no-store`.

Roll back by moving the pointer to the previous signed build. Keep every build for at least 7 days after it stops being current, and never delete the current or previous pointer target. Bot protection must never challenge the pointer or the `/b/` files.
