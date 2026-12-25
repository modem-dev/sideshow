import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../server/app.ts";
import { coerceSurfaces, validateSurfaces } from "../server/postSurfaces.ts";
import { createSqliteStorage } from "../server/sqliteStorage.ts";
import { SqlStore } from "../server/sqlStore.ts";
import { HISTORY_LIMIT, type HtmlSurface, isHtmlDocument, type Surface } from "../server/types.ts";

const DOC =
  '<!doctype html>\n<html lang="en"><head><title>Mine</title></head><body><p>hi</p></body></html>';

const makeApp = () => {
  const store = new SqlStore(createSqliteStorage());
  const app = createApp({ store, viewerHtml: "", guideMarkdown: "", setupText: "" });
  const send = async (method: string, path: string, body: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { store, app, send };
};

test("isHtmlDocument recognizes whole documents and leaves fragments alone", () => {
  for (const html of [
    DOC,
    "<!DOCTYPE HTML><p>x",
    "\uFEFF <!-- a --> <!-- b -->\n<html>",
    '<html lang="en">',
  ])
    assert.ok(isHtmlDocument(html), html);
  for (const html of ["<p>x</p>", "<!-- open <html>", "<htmlish>", "", "text <!doctype html>"])
    assert.ok(!isHtmlDocument(html), html);
});

test("isHtmlDocument stays linear on repeated comments", () => {
  const started = performance.now();
  assert.ok(!isHtmlDocument("<!---->".repeat(100_000) + "<p>"));
  assert.ok(performance.now() - started < 1000);
});

test("both parse modes flag documents; kits or an explicit false opt out", async () => {
  const flag = (s: Surface | undefined) => (s as HtmlSurface | undefined)?.document;
  for (const parse of [
    coerceSurfaces,
    async (raw: unknown) => {
      const r = await validateSurfaces(raw);
      assert.ok(r.ok);
      return r.surfaces;
    },
  ]) {
    assert.equal(flag((await parse([{ kind: "html", html: DOC }]))[0]), true);
    assert.equal(flag((await parse([{ kind: "html", html: "<p>x</p>" }]))[0]), undefined);
    assert.equal(
      flag((await parse([{ kind: "html", html: DOC, kits: ["issues"] }]))[0]),
      undefined,
    );
    assert.equal(flag((await parse([{ kind: "html", html: DOC, document: false }]))[0]), false);
  }
  const both = await validateSurfaces([
    { kind: "html", html: DOC, document: true, kits: ["issues"] },
  ]);
  assert.ok(!both.ok);
});

test("a document is served as written, under a complete sandboxed policy header", async () => {
  const { app, send } = makeApp();
  const { body: post } = await send("POST", "/api/posts", {
    title: "T",
    surfaces: [{ kind: "html", html: DOC }],
  });
  const res = await app.request(`/s/${post.id}?part=0`);
  const html = await res.text();
  assert.ok(html.startsWith(DOC), "markup is untouched");
  assert.ok(html.includes("window.sendPrompt"), "bridge is appended");
  assert.ok(!html.slice(DOC.length).includes("<style"), "no sideshow styles");
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /^sandbox allow-scripts; default-src 'none'; /);
  assert.ok(!csp.includes("allow-same-origin"));
});

test("a full document stored before the flag existed keeps the wrapped rendering", async () => {
  const { store, app, send } = makeApp();
  const session = await store.createSession({ agent: "a" });
  const post = (await store.createPost({
    sessionId: session.id,
    title: "Old",
    surfaces: [{ kind: "html", html: DOC }],
  }))!;
  const before = await app.request(`/s/${post.id}?part=0`);
  assert.equal(before.headers.get("content-security-policy"), "sandbox allow-scripts");
  assert.ok((await before.text()).includes("<title>Old</title>"));

  await send("PATCH", `/api/posts/${post.id}`, { title: "Renamed" });
  assert.equal(((await store.getPost(post.id))!.surfaces[0] as HtmlSurface).document, undefined);
  await send("PATCH", `/api/posts/${post.id}`, { content: DOC });
  assert.equal(((await store.getPost(post.id))!.surfaces[0] as HtmlSurface).document, true);
});

test("versions live in their own rows, capped, and go away with the post", async () => {
  const sql = createSqliteStorage();
  const store = new SqlStore(sql);
  const session = await store.createSession({ agent: "a" });
  const make = () =>
    store.createPost({ sessionId: session.id, surfaces: [{ kind: "html", html: "0" }] });
  const post = (await make())!;
  const other = (await make())!;
  for (let i = 1; i <= HISTORY_LIMIT + 5; i++)
    await store.updatePost(post.id, { surfaces: [{ kind: "html", html: String(i) }] });
  await store.updatePost(other.id, { title: "x" });

  const got = (await store.getPost(post.id))!;
  assert.equal(got.history.length, HISTORY_LIMIT);
  assert.equal(got.history[0].version, got.version - HISTORY_LIMIT);
  assert.equal(got.history.at(-1)!.version, got.version - 1);
  assert.equal(sql.exec("SELECT history FROM posts WHERE id = ?", post.id).one().history, "[]");

  const count = () => sql.exec("SELECT COUNT(*) AS n FROM post_versions").one().n;
  assert.equal(count(), HISTORY_LIMIT + 1);
  await store.removePost(post.id);
  assert.equal(count(), 1);
  await store.removeSession(session.id);
  assert.equal(count(), 0);
});

test("history written by older code is lifted on boot, including after a rollback", async () => {
  const sql = createSqliteStorage();
  const store = new SqlStore(sql);
  const session = await store.createSession({ agent: "a" });
  const post = (await store.createPost({
    sessionId: session.id,
    title: "v1",
    surfaces: [{ kind: "html", html: "one" }],
  }))!;
  const v1 = { version: 1, title: "v1", surfaces: post.surfaces, at: post.updatedAt };
  const asOldCode = (version: number, history: unknown[]) =>
    sql.exec(
      "UPDATE posts SET version = ?, history = ? WHERE id = ?",
      version,
      JSON.stringify(history),
      post.id,
    );

  asOldCode(2, [v1]);
  assert.deepEqual((await new SqlStore(sql).getPost(post.id))!.history, [v1]);

  // rolled back: old code sees an empty history and appends version 2 to it
  const v2 = { ...v1, version: 2, title: "v2" };
  asOldCode(3, [v2]);
  assert.deepEqual((await new SqlStore(sql).getPost(post.id))!.history, [v1, v2]);
  assert.deepEqual((await new SqlStore(sql).getPost(post.id))!.history, [v1, v2]);
});
