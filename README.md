# nexus-agent-builds

Build workspace for NEXUS AI agent mode: the app sends one HTML file, a workflow here builds it into an Android APK, and the app hands back the download link.

## What is here

- `.github/workflows/agent-build.yml` - the build. Takes a job id, expects the project under `builds/<job>/`, builds a debug APK with Gradle, and publishes it as the release `agent-<job>`. Dispatched only by the Worker.
- `agent-worker/agent-module.js` - the Worker module that does the work: `POST /agent/html-apk` (fixed WebView template, package `ai.nexus.gen`, one `index.html` asset) and `GET /agent/build/<job>` for polling. It commits the generated project here and dispatches the workflow.
- `dev-web/index.html` - the dev edition of the app with the HTML-to-APK button and sheet. This is the source to publish, not a build artifact.

## Deploy steps still outstanding

1. **GitHub token (blocked).** GitHub refuses to create a personal access token for `@selimsyelim-nexus` while two-factor authentication is off on the account (Settings > Password and authentication). Turn 2FA on, then create a fine-grained token at <https://github.com/settings/personal-access-tokens/new>: resource owner `selimsyelim-nexus`, "Only select repositories" = `nexus-agent-builds`, permissions `Actions: Read and write` and `Contents: Read and write`, 90 days. Do not commit it anywhere.
2. **Deploy the Worker.** Cloudflare dashboard > Workers & Pages > `nexus-ai` > edit code. Append `agent-worker/agent-module.js` to the existing script and, inside the existing `fetch()` handler, route before the current handling:
   ```js
   if (url.pathname.startsWith("/agent/")) return handleAgent(req, env, url);
   ```
   Deploy. Nothing else in the existing Worker changes.
3. **Worker configuration.** Secret `GH_TOKEN` = the token from step 1. Secret `AGENT_KEY` = a fresh random value, regenerated at deploy time (48 hex characters is what the app expects). Var `BUILDS_REPO` = `selimsyelim-nexus/nexus-agent-builds`.
4. **Verify.** `POST /agent/html-apk` with header `x-agent-key: <AGENT_KEY>` and body `{"name":"Test","html":"<h1>hi</h1>"}` returns `202` with a `job`. Poll `GET /agent/build/<job>` with the same header until `status` is `done`; `apk_url` must be a release asset.
5. **Publish the dev app.** Set `AGENT_KEY` in `dev-web/index.html` (it is `REGENERATE_AT_DEPLOY` here on purpose) to the same value as the Worker secret, publish that file to the Pages site, and rebuild the dev APK so the button is in the app too.

## Rules

- No tokens or API keys in this repo, ever. `GH_TOKEN` exists only as a Worker secret. `AGENT_KEY` is a soft secret that ships inside the app by design; anyone who extracts it from the APK can dispatch builds here, which is why the token is scoped to this one repo.

## Notes on the module

- The base64 encoder chunks in 32 KB blocks. The first version spread the whole byte array into `String.fromCharCode`, which throws above roughly 100 KB of text, so any real HTML page would have failed.
- `/agent/*` answers the CORS preflight (`OPTIONS`, allowing `content-type` and `x-agent-key`). The Pages-hosted dev edition calls from another origin and needs it; the Android app does not.
