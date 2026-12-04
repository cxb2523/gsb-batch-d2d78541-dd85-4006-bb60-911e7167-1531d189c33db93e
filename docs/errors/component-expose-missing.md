# NF-043: Remote component build does not expose the requested module

## Why This Error Occurred

The host asked a components remote for a module, such as `./Header`, that the build's signed descriptor does not list under `assets.exposes`. The runtime refuses before it requests anything, on the server and in the browser, and renders the error fallback.

This is a fact of the build, so it is never retried. The build stays refused until the host gets a different one, for example after the remote's pointer moves. Dev builds and older descriptors have no asset list, and fail on load with `NF-029` instead.

## Possible Ways to Fix It

- Check the expose name in `createRemoteComponent`. It must match the remote's `exposes` key, including the leading `./`.
- If the remote removed the module, move its pointer back to a build that has it. No host deploy is needed.
- Run `nf-check-compat` before you promote a build. It fails when a required expose is missing.

## Useful Links

- [Release a remote](../guides/remote-components/releasing.mdx)
