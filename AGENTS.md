# AGENTS.md

Chrome extension (Manifest V3) that adds keyboard shortcuts for tabs and tab groups. Published on the Chrome Web Store as `nnbnphmhdbcgnekonlgniafbpcpapkep`. See README.md for what each feature does.

## Existing users

This extension is published and people already use it. Updates must not change how it behaves for them:

- New behavior that happens without a shortcut (like moving or closing tabs on its own) is a setting, off by default.
- New commands have no default shortcut (`suggested_key`). Users bind them in `chrome://extensions/shortcuts`.
- Don't change existing commands' behavior or default shortcuts.
- A new permission with a warning disables the extension for existing users until they accept it. Use `optional_permissions` and request it when the feature is first used.

## Terminology

The window is laid out as `pinned tabs | regular tabs | barrier | sticky tabs`. The barrier is the leftmost tab group titled with only dashes, like `---`. Regular tabs are temporary and auto-close can close them; new tabs open as the newest regular tab, just left of the barrier. Sticky tabs are kept. Versions up to 1.0.12 had it the other way around, with kept tabs on the left and called the barrier "the separator".

## Layout

- `src/background.ts`: service worker. `handleCommand` runs each keyboard command; `closeStaleTabs` runs hourly from a `chrome.alarms` alarm.
- `src/getNextTab.ts`, `src/barrier.ts`: pure logic with no `chrome.*` calls, so they can be unit tested in Node.
- `src/settings.ts`: settings in `chrome.storage.sync`, with defaults.
- `src/options.html`, `src/options.ts`: the extension's options page.
- `src/offscreen.html`, `src/offscreen.ts`: offscreen document that writes to the clipboard, since service workers can't.
- `manifest.json`: commands, permissions, version. Copied into `dist/` by the build.
- `tests/extension.spec.ts`: Playwright tests against the real extension.
- `deploy.sh`, `package.sh`: release scripts.
- `.github/workflows/publish.yml`: on every push to `main`, runs the tests, then `./deploy.sh --if-new`, which publishes when `manifest.json`'s version is new.

## Commands

```bash
npm install
npx playwright install chromium   # once, for the browser tests
npm run build                     # tsc into dist/, plus manifest, icon, options.html
npm run typecheck
npm test                          # unit tests, then browser tests
```

`dist/` is the complete unpacked extension. `./try.sh` builds it and opens it in Chrome for Testing with a separate profile, for trying changes by hand. Chrome caches an unpacked extension's service worker per version and reuses it across launches, so `./try.sh` deletes `.chrome-profile/Default/Service Worker` before each launch. If someone reports a change not taking effect in that browser, check it was relaunched with `./try.sh`.

## Conventions

- TypeScript with `strict`. Imports between source files use the `.ts` extension (`import { x } from "./x.ts"`); `tsc` rewrites them to `.js`. This lets Node run the unit tests on the `.ts` files directly.
- The service worker is an ES module (`"type": "module"` in the manifest).
- A new file that the extension loads directly, like an HTML page, must be added to the `cp` in the `build` script in `package.json`.
- Keep dependencies to dev tooling only (`typescript`, `@types/chrome`, `@playwright/test`). The extension ships no third-party code.
- Don't add the `tabs` permission. `chrome.tabs` works without it; it only unlocks reading a tab's `url`, `pendingUrl`, `title` and `favIconUrl`, which this extension doesn't need. Requesting it anyway got 1.0.8 rejected as "Purple Potassium" (requesting but not using a permission).
- Create tabs with `createTab` in `background.ts`, not `chrome.tabs.create`. The `tabs.onCreated` listener moves new tabs to just left of the barrier, and `createTab` is how it knows to leave the extension's own tabs alone.
- `clipboardWrite` is in `optional_permissions` and requested on first use of `copy-url`, because a new permission with a warning disables the extension for existing users until they accept it. Use optional permissions the same way for any future permission with a warning. `permissions.request` must run during the shortcut's user gesture, before any `await`.
- New permissions can trigger a warning to users and a slower store review. Prefer ones with no warning, and mention any new permission in the commit message. The user has to justify each new permission in the Developer Dashboard's Privacy practices tab, or publishing fails with `INVALID_ITEM_METADATA`. The dashboard only shows the field after the build is uploaded, so run `./deploy.sh --upload-only` first.
- Comments explain why, not what.

## Testing

Put logic that doesn't need `chrome.*` into a pure function with a unit test (`src/*.test.ts`, Node's built-in `node:test`).

Test anything that touches tabs in `tests/extension.spec.ts`. `tests/copyUrl.spec.ts` loads a copy of `dist/` with extra permissions, because tests can't press shortcuts (which grants `activeTab`) or accept permission prompts. Those tests load `dist/` into Playwright's Chromium (`channel: "chromium"`, because the default headless shell can't load extensions). Automated tests can't press extension keyboard shortcuts, so the tests call `handleCommand` and `closeStaleTabs` directly in the service worker. `background.ts` exposes both on `globalThis` for this.

Each test case describes tab layouts as strings:

```
["move-across-separator", "a b+ ---{x} c d* e+", "a b+ d* e+ ---{x} c"],
```

- `[a b]` is an expanded group and `{a b}` a collapsed one. A prefix sets the group's title: `---{x}`. The barrier is the leftmost group titled with only dashes (`-`, `—`, ...), see `isBarrier` in `src/barrier.ts`.
- `*` marks the active tab and `+` other selected tabs.
- Tabs the extension creates show up as `new`.

Run browsers headless. A visible browser window pops up over whatever the user is doing. Don't use `--headed` or `headless: false` unless the user asks.

Every test starts from a fresh set of tabs and default settings. The "new tab from" tests turn on moving new tabs to just left of the barrier. 

When adding a test, check it fails without the fix. Chrome's tab APIs have off-by-one surprises around group edges and collapsed groups, which is why these tests use a real browser instead of mocks.

## Keyboard shortcuts

Never rename a command in `manifest.json`. Chrome stores users' shortcuts by command name, so a rename unbinds it. That's why `new-tab-after-separator` and `move-across-separator` keep their old names. The same goes for keys in `chrome.storage.sync`: `getSettings` still reads 1.0.12's `openNewTabsAfterSeparator`.

Don't add `suggested_key` defaults to existing commands: users already have their own bindings, and a new default can take a key they use. Chrome also ignores `suggested_key` for keys it uses itself (like ⌘T and ⌘D), allows at most 4, and only applies them on a fresh install. Users bind shortcuts in `chrome://extensions/shortcuts`.

Extension shortcuts can only use A-Z, 0-9, comma, period, arrows, Home/End, PageUp/PageDown, Space, Insert, Delete and media keys, and can't combine ⌘ (Ctrl) with Option (Alt). So Chrome's ⌘⇧[ / ⌘⇧] can't be rebound.

When adding a command, update the shortcut table in README.md.

## Pushing

Brian is the only one working in this repo, so there are no pull requests. Finish every change that touches the extension by bumping the patch version in `manifest.json` (`1.0.15` to `1.0.16`), committing, and pushing, which releases it (see Releasing). Put the version at the start of the commit title, like `1.0.14: ⌘D moves a tab's whole group across the barrier`. A change that only touches docs, tests or tooling doesn't need a version bump, but still commit and push it.

To push, rebase onto the latest `main` and push straight to `main`, even from a worktree branch:

```bash
git fetch origin
git rebase origin/main
git push origin HEAD:main
```

Don't open a PR or push the worktree branch. Pushing without a version bump only runs the tests.

## Releasing

Every extension change is released (see Pushing). To release:

1. Bump `"version"` in `manifest.json`. Before pushing, check `./deploy.sh --status` from the main checkout (worktrees don't have `.deploy.env`): if a version is still in review, the upload fails, so tell Brian instead of pushing.
2. Push to `main`. The `Test and publish` GitHub Action runs the tests, uploads the zip, and submits it for review. Check it with `gh run watch`.

`./deploy.sh` still works locally and does the same thing. If a version adds a permission, run `./deploy.sh --upload-only` first (see Conventions).

Credentials are in the untracked `.deploy.env` and in the repo's GitHub Actions secrets. Never print or commit them.

- `./deploy.sh --status` shows the published and in-review versions.
- Uploads fail while a version is in review. `./deploy.sh --cancel` withdraws it. That's a user-visible action, so ask before using it.
