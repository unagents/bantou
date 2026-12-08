# bantou-web

The web app: a Nuxt backend behind Cloudflare Access (guard) plus the SPA.

## e2e

`bun run e2e` (in `packages/web`) builds the backend (`nuxt build`) and runs Playwright against it, with a fake center (`e2e/stack.ts`) answering GraphQL. Run it before publishing. The fake center is checked against the real center schema (`e2e/schema-check.ts`): a field that differs from the schema fails the run.
Set `CHROMIUM_PATH` to use an existing chromium (headless shell).
