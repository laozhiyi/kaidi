# Repository Guidelines

## Project Structure & Module Organization

云速取 is a native WeChat Mini Program using WeChat Cloud Development.

- `miniprogram/projects/crun/`: feature pages, components, business helpers, and assets. Shared code lives in `miniprogram/cmpts/`, `helper/`, and `tpls/`. Register pages in `miniprogram/app.json`.
- `cloudfunctions/mcloud/`: API, scheduled jobs, and payment callbacks. Within `project/crun/`, `public/route.js` maps controllers; `service/` implements business rules; `model/` defines persistence. `cloudfunctions/payNotify/` is disabled; never configure payment callbacks there.
- `scripts/tests/` and `scripts/test-support/`: regression tests and fixtures.
- `deployment/`: database rules and indexes. Maintained documentation belongs in `docs/`, indexed by `README.md`.

## Build, Test, and Development Commands

Import the repository root into WeChat Developer Tools. Confirm AppID and cloud environment; use **Compile** locally and **Preview** for device validation.

- `npm install --prefix cloudfunctions/mcloud --no-package-lock --ignore-scripts --no-audit --no-fund`: install cloud dependencies.
- `npm test --prefix cloudfunctions/mcloud`: run regressions; use `npm.cmd` if PowerShell blocks npm.
- `node scripts/check-architecture-source.cjs`: validate syntax, imports, and routes.
- `node scripts/check-miniprogram-pages.cjs`: validate pages, components, and references. Add `--wcc "<wcc.exe>" --wcsc "<wcsc.exe>"` for native template/style compilation.

## Coding Style & Naming Conventions

Use CommonJS, native WXML/WXSS, and surrounding indentation; Developer Tools uses four-column tabs. Match page basenames across `.js`, `.json`, `.wxml`, and `.wxss`. Follow names such as `mail_service.js` and `order_sync_biz.js`. Preserve school/campus scoping and server-side authorization in queries.

## Testing Guidelines

Use `node:test` and `node:assert/strict`; name tests `*.test.js`. Run focused checks with `node --test scripts/tests/tenant-services.test.js`. Reuse existing fixtures; cover changed behavior, permission failures, and relevant retries/concurrency. Validate WeChat authorization, payments, and subscriptions on a device in the target environment.

## Commit & Contribution Workflow

Follow `CONTRIBUTING.md`: work directly on `main`, without branches or pull requests. Before pushing, run `git pull --rebase origin main` and the regression suite; never force-push. Use focused Chinese commit subjects, such as `订单详情去掉预计送达一行`. For substantial changes, describe behavior, validation, and deployment requirements in the commit body. Git pushes do not deploy cloud functions or publish the Mini Program; follow `docs/DEPLOYMENT.md`.

## Security & Repository Hygiene

Keep credentials, certificates, `.env`, and `project.private.config.json` local. Put generated previews, logs, screenshots, and scratch scripts in ignored `.tmp/`. Add no unapproved root files or process-report Markdown. Update existing documentation in place; register new module references in README. `repo-hygiene.test.js` enforces repository rules. `CLAUDE.md` delegates to this guide; maintain shared agent instructions here.
