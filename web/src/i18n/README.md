# Adding a language

1. Copy `locales/en.json` to `locales/<code>.json` and translate the values. Keep all keys and named placeholders such as `{appName}`. Keep brand text and language names as written.
2. In `translations.ts`, import the file and add the code to `Language` and `locales`. Add the language’s name under `language.<code>` in every locale. English is the source and fallback.
3. Pass the selected code to `<I18nProvider language={language}>`. Components can call `useI18n()` to get `t` and `translateErrorCode` for the current language.
4. Run `npm run typecheck` and `npm test` from the repository root. The locale test checks every JSON catalog against English.

Render translations as React text, for example `{t('login.title', { appName: t('app.name') })}`.

Use the provider's `t` in React components that subscribe to the language directly. Use
`translate` for editor widgets, DOM labels, and event callbacks that can outlive a React
render. Store error codes or defer translation until rendering for messages that remain on
screen across a language change. Use `translateError` on API and IPC errors so diagnostics
sent by a backend stay out of user-facing messages.
