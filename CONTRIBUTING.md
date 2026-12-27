# Contributing

## Repository layout

- `pkg/`: Go packages (API, media, RPC, application logic).
- `cmd/`: Go command entry points.
- `js/web/`: web frontend.
- `js/e2e-web/`: Playwright end-to-end tests.
- `lexicons/`: source lexicons used to generate Go, JS, and API artifacts.
- `hack/`: development, provisioning, and test scripts.

## Building & dev

- `make dev-setup`: initial checkout setup (Meson, C/Rust deps, frontend build).
- `make dev`: normal development build.
- `make app`: rebuild embedded frontends after changing code under `js/`.
- `make container` / `make dev-container`: pinned Docker builder container workflow (see [docs/local-ci.md](docs/local-ci.md)).
- `go build ./pkg/... ./cmd/...`: Go build matching CI. Tests and binaries linking MoQ need `build-linux-amd64/rust/streamplace-native` in `CGO_LDFLAGS`, which Make sets.

## Lexicons

After editing files under `lexicons/`, regenerate bindings with `make lexicons`. Do not hand-edit generated output.

## Checks & tests

- `make check`: runs `golangci-lint`, `pnpm run check` (`knip`, workspace tests/typechecks, `prettier --check`), `gofmt`, and `cargo check -D warnings`.
- `make fix`: autofixes formatting (`prettier --write`, `gofmt -w`, `cargo fix`, `go mod tidy`).
- `go test -count=1 ./pkg/<package>/...`: targeted Go package tests (use `-run` for slow media/integration tests).
- `pnpm run check`: frontend checks across workspaces.
- `hack/e2e-web-local.sh`: local web Playwright harness and test suite.

## Conventions

- Go conventions: see [docs/go-conventions.md](docs/go-conventions.md).
