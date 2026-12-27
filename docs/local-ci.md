# Running the supported builds locally

`make all` runs the supported build targets in the pinned builder container
and leaves artifacts in `bin/`. It does not publish releases.

```sh
make all
```

Run it from a Linux host (or WSL2) with Docker. On the host it calls
`hack/container.sh`; inside the builder container it runs in place. The script
is `hack/all.sh`.

## What runs

- `test`: `make dev`, the Go test suite with `STREAMPLACE_TEST_COUNT=1`, and a
  lexicon regeneration check. The check fails only if running `make lexicons`
  changes the tree, so it also works with unrelated local edits (CI's
  `make ci-lexicons` compares the whole diff). The test build uses
  `build-test-linux-amd64` so that it does not share a build directory with the
  static release build.
- `linux-amd64`, `linux-arm64`, `darwin-arm64`: the node build, `test-vod` (where the binary can run),
  and local Debian packages for the Linux targets.

GitHub Actions publishes version-tag releases. npm, apt repository and Homebrew
publishing are not part of this fork's release pipeline.

## GitHub builds and releases

`.github/workflows/build.yaml` owns the build graph for pull requests, `next`
and stable `vX.Y.Z` tags. A single Linux job builds amd64 and arm64 binaries
and runs the existing native, VOD, lint and lexicon checks. Web tests and
container images reuse those binaries. `docker-builder.yaml` is the
single publisher of the pinned toolchain image. It runs for toolchain input
changes or manual dispatch; PRs only validate it. Topic branches receive the
full checks when a PR is opened. When a `next` push already has a stable tag at
its HEAD, the tag run owns the platform builds instead of building them twice.

After all platform builds, browser tests and image jobs pass, a version tag
publishes a GitHub Release in the current repository with:

- Linux amd64/arm64 and macOS arm64 node tarballs;
- `SHA256SUMS` for the downloaded assets.

The macOS tarballs contain the native CI binaries. Developer ID signing and
notarization remain available through the separate signing commands below.
Container images are published to `ghcr.io/izumoe/streamplace` on `next` and
stable version tags. PRs do not publish images or write registry caches.

Push a stable version tag to this fork to release it. The workflow requires the
tag to exist and derives release download URLs from `GITHUB_REPOSITORY`; it does
not create tags or contact the former GitLab package registry. A new tag starts
a release; rerunning an already published tag does not replace its assets.

## Build caches

CI loads the builder through Buildx using the toolchain workflow's registry layer
cache. It still evaluates the current Dockerfile, so a PR does not depend on its
new pinned image already being published.

Build jobs retain a bounded sccache disk cache for C/C++ and Rust, plus Go, Cargo
and pnpm caches. Caches exclude final frontend bundles, native build trees and
signing keys.
Source and compiler changes are checked by the compiler caches; frontend exports
are rebuilt from the current checkout. The first run populates these caches.

The builder includes sccache. For local Rust builds, set `RUSTC_WRAPPER=sccache`;
Meson detects it automatically for native C/C++, and the cross files use it when
available. Existing local setups still build without sccache. Use
`sccache --show-stats` to check whether a rebuild actually reused compilation.

## Building and signing separately

The macOS node binaries need the Developer ID certificate after they are
compiled. To keep the certificate off the build machine:

```sh
# Big machine (builder container):
make build-signable

# Signing machine (certificate + rcodesign):
make sign SIGN_INPUT=dist/streamplace-<version>-sign-input.tar.gz
```

`build-signable` compiles the darwin-arm64 binary with `SKIP_SIGN=1` and writes
`dist/streamplace-<version>-sign-input.tar.gz` plus a `.sha256`. The tarball
contains the unsigned binaries, `VERSION`, `COMMIT`, a `SHA256SUMS` file, and a
`SYMLINKS` listing. The build machine does not need any Apple credentials.

`build-signable` needs the pinned builder container (Go, Node/pnpm, Meson,
Rust, osxcross) and nothing else: no prior `make dev`, no Apple credentials,
and no macOS. `sign` needs `rcodesign` and `zip` for optional notarization,
but not the build toolchain.

`sign` verifies `SHA256SUMS` and `SYMLINKS`, signs each binary with `rcodesign`,
optionally submits it for notarization, and writes the release artifacts
to `bin/`:

- `streamplace-<version>-darwin-arm64.tar.gz`
- `streamplace-<version>-SHA256SUMS`

Without `SIGN_INPUT`, `make sign` signs the in-place `build-darwin-arm64` binary
(that mode needs Go to compute the version). The signing machine needs the
checkout for the signing scripts under `hack/` and `util/`.

Signing offline is supported with `SIGN_OFFLINE=1`. Note that Apple notarization
requires a secure timestamp from Apple's timestamp server, so an offline
signature is **not** notarizable without re-signing with the certificate while
online. If the signing machine can reach Apple, leave `SIGN_OFFLINE` unset and
set `APPLE_CODESIGN_API_KEY` to notarize in the same pass.

Relevant environment:

- `DEVELOPER_CERTIFICATE_BASE64`, `DEVELOPER_CERTIFICATE_PASSWORD` — required
  for a real signature; `ALLOW_ADHOC=1` permits unsigned artifacts instead.
- `APPLE_CODESIGN_API_KEY` — App Store Connect API key JSON, enables
  notarization (`SIGN_NOTARIZE=auto` by default).
- `SIGN_NOTARIZE=0|1|auto` — override notarization.
- `SIGN_TIMESTAMP_URL` — rcodesign timestamp server; `none` disables it.
- `SIGN_OFFLINE=1` — implies `SIGN_TIMESTAMP_URL=none` and `SIGN_NOTARIZE=0`.

`make all` still builds and signs in one go on the build machine; the split is
for moving the certificate to a separate environment.

## Notes

- A fresh checkout is assumed, like a CI runner. If `build-linux-amd64` was
  configured for the shared dev build, `make all` reconfigures it for the
  static release build. Run the release targets manually with a different
  `BUILDDIR` if you need to keep that dev build intact.
- The builder image must be the one pinned in `.ci/dockerfile-hash.yaml`.
  `hack/container.sh` warns if an existing container runs a different image;
  recreate it after the pin changes.
