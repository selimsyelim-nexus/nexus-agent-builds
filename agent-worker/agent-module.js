// Add to the NEXUS AI Worker. Secrets: GH_TOKEN (fine-grained, ONLY the builds repo,
// Contents RW + Actions RW), AGENT_KEY (shared secret the dev app sends).
// Vars: BUILDS_REPO = "owner/nexus-agent-builds"
const GH = "https://api.github.com";
const gh = (env, path, init = {}) =>
  fetch(GH + path, { ...init, headers: {
    Authorization: "Bearer " + env.GH_TOKEN, "User-Agent": "nexus-ai",
    Accept: "application/vnd.github+json", "Content-Type": "application/json", ...(init.headers || {}) } });
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
const SAFE = /^[A-Za-z0-9._\/-]{1,120}$/;
const b64 = (s) => { const b = new TextEncoder().encode(s); let o = ""; for (let i = 0; i < b.length; i += 0x8000) o += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(o); };
const MAX_FILES = 60, MAX_BYTES = 1_500_000;


// ---- HTML -> WebView APK template ----
export function webviewProject(name, html) {
  const label = String(name || "My App").replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 30) || "My App";
  const pkg = "ai.nexus.gen";
  const q = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return [
    { path: "settings.gradle", text: "pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\ndependencyResolutionManagement { repositories { google(); mavenCentral() } }\nrootProject.name = 'app'\ninclude ':app'\n" },
    { path: "build.gradle", text: "plugins { id 'com.android.application' version '8.3.2' apply false }\n" },
    { path: "gradle.properties", text: "org.gradle.jvmargs=-Xmx2g\nandroid.useAndroidX=false\n" },
    { path: "app/build.gradle", text: "plugins { id 'com.android.application' }\nandroid {\n  namespace '" + pkg + "'\n  compileSdk 34\n  defaultConfig { applicationId '" + pkg + "'; minSdk 21; targetSdk 34; versionCode 1; versionName '1.0' }\n  compileOptions { sourceCompatibility JavaVersion.VERSION_17; targetCompatibility JavaVersion.VERSION_17 }\n}\n" },
    { path: "app/src/main/AndroidManifest.xml", text: '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <uses-permission android:name="android.permission.INTERNET"/>\n  <application android:label="' + q(label) + '" android:usesCleartextTraffic="true" android:theme="@android:style/Theme.DeviceDefault.NoActionBar">\n    <activity android:name=".MainActivity" android:exported="true" android:configChanges="orientation|screenSize|keyboardHidden">\n      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>\n    </activity>\n  </application>\n</manifest>\n' },
    { path: "app/src/main/java/ai/nexus/gen/MainActivity.java", text: "package ai.nexus.gen;\nimport android.app.Activity;\nimport android.os.Bundle;\nimport android.webkit.*;\npublic class MainActivity extends Activity {\n  WebView w;\n  @Override protected void onCreate(Bundle b) {\n    super.onCreate(b);\n    w = new WebView(this); setContentView(w);\n    WebSettings s = w.getSettings();\n    s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setMediaPlaybackRequiresUserGesture(false); s.setAllowFileAccess(true);\n    w.setWebViewClient(new WebViewClient()); w.setWebChromeClient(new WebChromeClient());\n    w.loadUrl(\"file:///android_asset/index.html\");\n  }\n  @Override public void onBackPressed() { if (w.canGoBack()) w.goBack(); else super.onBackPressed(); }\n}\n" },
    { path: "app/src/main/assets/index.html", text: html },
  ];
}

export async function handleAgent(req, env, url) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type,x-agent-key",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-max-age": "86400" } });
  if (req.headers.get("x-agent-key") !== env.AGENT_KEY) return json({ error: "unauthorized" }, 401);
  if (req.method === "POST" && (url.pathname === "/agent/build" || url.pathname === "/agent/html-apk")) {
    const body = await req.json().catch(() => null);
    let files = body && body.files;
    if (url.pathname === "/agent/html-apk") {
      if (!body || typeof body.html !== "string" || !body.html.trim()) return json({ error: "html required" }, 400);
      files = webviewProject(body.name, body.html);
    }
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) return json({ error: "files: 1.." + MAX_FILES }, 400);
    let total = 0;
    for (const f of files) {
      if (!SAFE.test(f.path || "") || f.path.includes("..") || f.path.startsWith("/")) return json({ error: "bad path: " + f.path }, 400);
      total += (f.text || "").length;
    }
    if (total > MAX_BYTES) return json({ error: "project over 1.5 MB" }, 413);
    const job = "j" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    for (const f of files) {
      const r = await gh(env, `/repos/${env.BUILDS_REPO}/contents/builds/${job}/${f.path}`, {
        method: "PUT", body: JSON.stringify({ message: "agent " + job, content: b64(f.text || "") }) });
      if (!r.ok) return json({ error: "commit failed", status: r.status }, 502);
    }
    const d = await gh(env, `/repos/${env.BUILDS_REPO}/actions/workflows/agent-build.yml/dispatches`, {
      method: "POST", body: JSON.stringify({ ref: "main", inputs: { job } }) });
    if (d.status !== 204) return json({ error: "dispatch failed", status: d.status }, 502);
    return json({ job, status: "queued" }, 202);
  }
  const m = url.pathname.match(/^\/agent\/build\/(j[a-f0-9]{12})$/);
  if (req.method === "GET" && m) {
    const job = m[1];
    const r = await (await gh(env, `/repos/${env.BUILDS_REPO}/actions/workflows/agent-build.yml/runs?per_page=30`)).json();
    const run = (r.workflow_runs || []).find((x) => x.display_title === "build " + job);
    if (!run) return json({ job, status: "queued" });
    if (run.status !== "completed") return json({ job, status: "building" });
    if (run.conclusion !== "success") return json({ job, status: "failed", log_url: run.html_url });
    const rel = await (await gh(env, `/repos/${env.BUILDS_REPO}/releases/tags/agent-${job}`)).json();
    const a = (rel.assets || [])[0];
    return json({ job, status: "done", apk_url: a && a.browser_download_url });
  }
  return json({ error: "not found" }, 404);
}
// In the main fetch(): if (url.pathname.startsWith("/agent/")) return handleAgent(req, env, url);
