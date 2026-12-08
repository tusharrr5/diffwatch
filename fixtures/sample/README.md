# Fixture: `fixture-shop`

A tiny TS project with known changes. `../build-fixture.sh <dir>` turns it into a git repo:
`base/` becomes the `base` tag, and each folder in `changes/` becomes one commit on top of
`base`, tagged with the folder's name. A change folder holds only the files it overwrites.
Vitest builds it automatically (see `test/global-setup.ts`). You never run the script by hand.

This project is only ever read by DiffWatch. Its tests are never run.

## Import graph (base)

```
src/lib/math.ts ──┬── src/lib/index.ts (barrel: add, multiply as times) ──┬── src/services/report.ts (times)
                  │                                                       └── test/format.test.ts (times, User)
                  ├── src/services/cart.ts (add, via @lib/math alias) ── src/app.ts
                  │                                                    └── test/cart.test.ts
                  └── test/math.test.ts (add, average; direct)

src/lib/format.ts ── src/lib/index.ts (barrel: export *) ──┬── src/services/profile.ts (formatPrice, User) ── src/app.ts
                                                           │                                              └── test/profile.test.ts
                                                           └── test/format.test.ts (User)

src/loader.ts ·· import(`./plugins/${name}`) ·· src/plugins/greeter.ts   (dynamic: untraced)
src/styles.css                                                            (non-JS: untraced)
```

## How each test reaches the code

Barrel files only re-export, so they do **not** count as a hop.

| Test | Imports | Distance to math.ts | Distance to format.ts |
|---|---|---|---|
| `test/math.test.ts` | `src/lib/math.ts` directly | 1 | — |
| `test/format.test.ts` | via the barrel `src/lib/index.ts` | 1 (`times` only) | 1 (`User` only) |
| `test/cart.test.ts` | `src/services/cart.ts` directly | 2 (`add`) | — |
| `test/profile.test.ts` | `src/services/profile.ts` directly | — | 2 (`formatPrice`, `User`) |

## Known changes

| Tag | What changes | Expected outcome |
|---|---|---|
| `rename-export` | `formatPrice` → `formatCurrency`; callers NOT updated | breaking; `profile.ts` still uses the old name |
| `added-exports` | new export `subtract` in `math.ts`; new file `src/lib/stats.ts` with `Summary` and `median` | no findings (nothing can depend on them yet); all three listed in `addedExports` |
| `callers-updated` | same rename, `profile.ts` updated in the same commit | breaking contract, but internal and its only consumer `profile.ts` is updated in this PR: shown as "breaking (internal) · all callers updated in this PR" and left out of the headline's breaking count (decision #52) |
| `return-type` | `add()` returns `string` | breaking; `cart.ts` via alias; tests `math.test.ts` (1), `cart.test.ts` (2) |
| `optional-param` | `formatPrice(amount, currency?)` | non-breaking; consumers still listed |
| `interface-field` | `User` gains required `email` | breaking: `describeUser(user: User)` makes `User` an input, so callers must now provide `email` (was possibly-breaking before decision #30) |
| `internal-helper` | only private `roundTo()` changes | non-breaking `internal-helper-changed` on `average` |
| `comment-only` | a comment and whitespace inside `add()` | **zero findings** |
| `global-config` | `package.json` version bump | no findings; one `globalImpact` entry |
| `config-change` | adds `.diffwatch.yml` naming `src/lib/math.ts` as an entry point | no findings; one `globalImpact` entry. The PR is analyzed with the base commit's config (none), so nothing becomes public in this PR (decision #60) |
| `css-change` | `styles.css` colour change | no findings; one `untraced` entry |
| `docs-change` | adds `README.md` and `docs/guide.md` | no findings and **no** `untraced` entries (docs are ignored) |
| `plugin-change` | body of `src/plugins/greeter.ts` changes | no static consumers; `untraced` entry for `loader.ts`'s dynamic import (its prefix `./plugins/` matches) |

This column is only a sketch. The real spec is `fixtures/expected/<tag>.json`.

## Scenarios (own setup commit)

Folders in `scenarios/<tag>/` have `before/` (committed on top of `base`, tagged `<tag>-before`)
and `after/` (the change, tagged `<tag>`). Their expected report compares `<tag>-before` → `<tag>`.

| Tag | Setup (`before/`) | Change (`after/`) | Expected outcome |
|---|---|---|---|
| `test-detection` | `test/integration/math-check.ts` (a test by folder only) imports `multiply`; `checks/report.check.ts` (a test only by the `vitest.config.ts` include pattern) imports `report.ts` | body of `multiply` | both new files are **tests** (distance 1 and 2), and `math-check.ts` is **not** a consumer |
| `same-file-dependent` | `src/lib/pricing.ts`: `DisplayOptions extends PriceOptions`; `finalPrice` → private `withTax` → `roundPrice`; `checkout.ts` imports only `DisplayOptions`, `finalPrice`, `freeShippingLabel` | `PriceOptions.currency` → `currencyCode`; body of `roundPrice` | `PriceOptions`, `roundPrice`: direct, 0 consumers. `DisplayOptions` (breaking) and `finalPrice` (`uses-changed-export`) **indirect**, with `checkout.ts` and its test. `freeShippingLabel`: nothing |
| `call-signatures` | `src/lib/hooks.ts`: type guard `isFinalFailure(value): value is NotFound \| Timeout`, `type RequestHook = (url, attempt) => void`, `const noopHook: RequestHook` | predicate widened with `\| Retry`; `RequestHook` takes one `state: RequestState` | all **breaking**: predicate shown as `value is …` (not `boolean`); `RequestHook` and (indirect) `noopHook` compared with the function rules |
| `variance` | `src/lib/request.ts`: `request(url, options?: RequestOptions, onResponse?: ResponseHook): ResponseInfo`, `ResponseHook = (info: ResponseInfo) => void`, `statusText(code: number): string` | `throwOnError?: boolean` widened with a function; `ResponseInfo` gains required `url`; `statusText(code: 200 \| 404): 'OK' \| 'Not Found'` | input widened and output member added → **non-breaking**; output return narrowed → non-breaking; input param narrowed → **breaking**; `ResponseHook` (only names `ResponseInfo`) **hidden** as mention-only |
| `module-augmentation` | `src/lib/registry.ts`: `interface Registry { core }`, `lookup(registry: Registry): Registry`; `src/lib/registry-extra.ts` adds `extra: number` to `Registry` with `declare module './registry'` | `Registry` gains `version`; the augmentation is deleted | `Registry` **breaking**: `extra` removed (head type must not still contain it); `lookup` (only names `Registry`) **hidden** as mention-only; `registry-extra.ts:1` **untraced** (augmentation changed) |
| `alias-names` | `src/lib/request-types.ts`: generic alias with a default, `Req<T = unknown>` (like ky's `KyRequest`); `src/lib/hook-state.ts` imports it: `HookState = { request: Req; retryCount }` | `HookState` gains required `attempt` | signatures print `request: Req`, not the expanded `{ json: <J>() => … } & { url: string }` |
| `public-api` | `package.json` gains `exports` → `./dist/lib/index.{js,d.ts}` (build output, mapped back to `src/lib/index.ts`) | `add` returns `string`; private `roundTo` rewritten | `add` **public** (`publicVia`: math.ts → barrel index.ts); `average` **internal** (index.ts doesn't re-export it). Every other report is `internal`: the base package.json names no entry points |
| `test-ranking` | `src/api/index.ts` has its own code AND re-exports `clamp` from `range.ts` (not a pure barrel, like ky's entry); `test/api-1..6` import only `percent`; `test/z-clamp.test.ts` imports `clamp` | optional param on `clamp` | all 7 tests at distance 2, `z-clamp` **first** (`importsChangedName: true`) despite sorting last by path; text report shows 5 and "+2 more" |
| `variance-both` | `src/lib/settings.ts`: `applySettings(settings: Settings): Settings` (Settings flows **both** ways) | `theme?: string` → `string \| null` (widened); `pageSize: number` → `10 \| 20` (narrowed) | both **possibly-breaking**, each saying which code is at risk; `applySettings` (only names `Settings`) **hidden** as mention-only |
| `public-type-chain` | `package.json` entry point as in `public-api`; the barrel re-exports only `FetchOptions` from `src/lib/fetch-options.ts`, whose `method?: HttpMethod` names `HttpMethod = Method`; `ResolvedFetchOptions` (not re-exported) also names `HttpMethod` | `Method` gains `'query'` (like ky #873) | `Method` and `HttpMethod` **public** through `FetchOptions` (`publicThrough`); `FetchOptions` **shown** even though it only names the changed type, because it is public and the type it names is possibly-breaking; `ResolvedFetchOptions` (internal) stays **hidden** |
| `tuple-append` | `src/lib/methods.ts`: `methods = ['get', 'post'] as const`, read by `setupHandlers` | `'query'` appended (like ky #873's `requestMethods`) | still **breaking** (decision #30: widened where callers read it), but the reason says 1 element was added at the end, not that the types are "unrelated" |
| `self-import` | `package.json` gets `name: fixture-shop` and `exports` for `.` and `./math` (a `source` condition first, like zod's `@zod/source`); `test/self-root.test.ts` imports `'fixture-shop'`, `test/self-math.test.ts` imports `'fixture-shop/math'`; workspace sibling `packages/cli/src/main.ts` imports `'fixture-shop'` | `add` returns `string` | both self-importing tests are found (distance 1, import the name), `packages/cli/src/main.ts` is a consumer through the barrel, and `publicVia` is just `math.ts` (the `./math` export publishes it directly) |
| `test-name-match` | `src/geo/circle.ts#circleArea`, a barrel `src/geo/index.ts`, and `describe.ts` that calls it; `a-geo.test.ts` takes the barrel as a namespace (`import * as geo`), `b-named.test.ts` imports `circleArea` by name, `circle.test.ts` and `a-other.test.ts` import only `describeCircle` | optional param on `circleArea` | tests ranked `b-named` (imports the name), `circle.test` (`nameMatch: circle`, distance 2), then `a-geo` (distance 1; a namespace import does **not** count as importing the name), `a-other` |
| `covered-cascade` | `src/lib/rules.ts`: `nameRule` and `emailRule` both call `baseRule`; `services/form.ts` imports `baseRule` and `nameRule`, `services/signup.ts` imports only `emailRule`; one test each | body of `baseRule` | `baseRule` body-only; `emailRule` **shown** (`uses-changed-export`: it adds `signup.ts` and its test); `nameRule` **hidden** in `hiddenCovered` (everything it reaches, `baseRule` already lists) |
| `public-surface` | `package.json` exports `.`, `./widgets` and the pattern `./utils/*` (like Hono); `src/utils/slug.ts`, nested `src/utils/text/trim.ts`; `src/widgets/index.ts` does `import { widget } from './widget'` then `export { widget as makeWidget }` (like Hono's `jsx/index.ts`); `test/slug.test.ts` imports `'fixture-shop/utils/slug'`, `test/widget.test.ts` imports `makeWidget` | `slugify` gains a required param; `trimAll` body; `widget` may return `undefined` | all three **public**: the two utils are entry points through the pattern (`publicVia` is the file itself, nested one included), `widget` via `index.ts` as `makeWidget`; `slug.test.ts` is found through the pattern import; `widget.test.ts` now imports the changed name (through the import-then-export) |
| `colocated-test` | `src/auth/index.ts#basicAuth` with its own test next to it, `src/auth/index.test.ts` (no name match: `index`); `adapters/auth.test.ts` (name matches `auth`) and `adapters/aws/index.test.ts` also import `basicAuth` (like Hono #5676) | `basicAuth` throws on non-strings | all three import the name at distance 1; the colocated test ranks **first** (`colocated: true`), then the name match, then the rest |
| `config-entry-points` | `.diffwatch.yml` lists `src/lib/math.ts`, `src/services/*.ts` and `src/missing/*.ts` (matches nothing) as entry points; the base package.json names none | `add` returns `string` | `add` **public** with `publicVia` = `math.ts` itself (without the config it would be internal); `diffwatch surface` shows the entries came from `.diffwatch.yml` and lists `src/missing/*.ts` as unmapped |
