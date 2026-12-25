import {
  type Asset,
  type WorkspaceSnapshot,
  collectAssetIds,
  type Comment,
  type CommentQuery,
  type CreateAssetInput,
  type CreateCommentInput,
  type CreateSessionInput,
  type CreatePostInput,
  hashAssetId,
  HISTORY_LIMIT,
  htmlSurface,
  MAX_WORKSPACE_ASSET_BYTES,
  newId,
  normalizeSurfaceIds,
  reservedAgent,
  selectEvictions,
  type Session,
  type SqlStorage,
  type SqlStorageValue,
  stripNul,
  stripNulStep,
  type Store,
  type Post,
  type Surface,
  type PostVersion,
  type TraceStep,
  type UpdatePostInput,
} from "./types.ts";

// Store implementation on SQLite — a Durable Object's `ctx.storage.sql` in the
// Worker, or node:sqlite via an adapter on Node (see server/sqliteStorage.ts).
// One workspace = one database, so plain SQL with no tenant columns.
export class SqlStore implements Store {
  private sql: SqlStorage;
  // Cached set of asset ids referenced by any live surface (current or a
  // historical version of any post). Built lazily and maintained incrementally
  // — createPost/updatePost add to it, removes invalidate it — so isAssetReferenced
  // (hit on every /a/:id miss) and putAsset's eviction scan no longer re-parse
  // every post's and version's surfaces JSON on each call. Stays correct because post
  // history is append-only: a surface only ever moves INTO history, so an asset
  // id once referenced stays referenced until the whole post (and its history)
  // is deleted — at which point we invalidate and recompute from scratch.
  private assetRefCache: Set<string> | undefined;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, agent TEXT NOT NULL, title TEXT, cwd TEXT,
        createdAt TEXT NOT NULL, lastActiveAt TEXT NOT NULL,
        agentSeq INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS posts (
        id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, title TEXT NOT NULL,
        surfaces TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        version INTEGER NOT NULL, history TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comments (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL,
        sessionId TEXT NOT NULL, postId TEXT, postTitle TEXT,
        author TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, kind TEXT NOT NULL,
        contentType TEXT NOT NULL, byteLength INTEGER NOT NULL, filename TEXT,
        data BLOB NOT NULL, createdAt TEXT NOT NULL, lastAccessedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY, value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS trace_steps (
        sessionId TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT,
        label TEXT NOT NULL, detail TEXT, ts TEXT,
        PRIMARY KEY (sessionId, seq)
      );
      CREATE TABLE IF NOT EXISTS post_versions (
        postId TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
        surfaces TEXT NOT NULL, at TEXT NOT NULL,
        PRIMARY KEY (postId, version)
      );
    `);
    // Workspaces created before agentSeq existed need the column added; SQLite
    // has no ADD COLUMN IF NOT EXISTS, so probe and patch.
    const sessionCols = this.sql.exec("SELECT name FROM pragma_table_info('sessions')").toArray();
    if (!sessionCols.some((c) => c.name === "agentSeq")) {
      this.sql.exec("ALTER TABLE sessions ADD COLUMN agentSeq INTEGER NOT NULL DEFAULT 0");
    }
    const commentCols = this.sql.exec("SELECT name FROM pragma_table_info('comments')").toArray();
    if (!commentCols.some((c) => c.name === "anchor")) {
      this.sql.exec("ALTER TABLE comments ADD COLUMN anchor TEXT");
    }
    this.migrateToSurfaces();
    this.migrateToPosts();
    this.migrateSurfaceIds();
    this.migrateHistoryToVersions();
    this.createIndexes();
  }

  // Add indexes after the column/table migrations above: older workspaces may
  // still call comments' post columns snippetId/surfaceId when the base schema
  // is first opened. IF NOT EXISTS makes this an in-place, idempotent migration
  // for deployed Durable Objects as well as local SQLite databases.
  private createIndexes() {
    this.sql.exec(`
      CREATE INDEX IF NOT EXISTS sideshow_posts_session_created_at_idx
        ON posts (sessionId, createdAt);
      CREATE INDEX IF NOT EXISTS sideshow_posts_updated_at_idx
        ON posts (updatedAt DESC);
      CREATE INDEX IF NOT EXISTS sideshow_comments_session_seq_idx
        ON comments (sessionId, seq);
      CREATE INDEX IF NOT EXISTS sideshow_comments_post_seq_idx
        ON comments (postId, seq);
      CREATE INDEX IF NOT EXISTS sideshow_comments_id_idx
        ON comments (id);
      CREATE INDEX IF NOT EXISTS sideshow_assets_session_idx
        ON assets (sessionId);
    `);
  }

  // Pre-0.5.0 workspaces stored a `snippets` table and `comments.snippetId`. Lift
  // them into the posts model in place — deployed DOs can never be reset.
  private migrateToSurfaces() {
    const commentCols = this.sql
      .exec("SELECT name FROM pragma_table_info('comments')")
      .toArray()
      .map((c) => c.name as string);
    if (commentCols.includes("snippetId") && !commentCols.includes("surfaceId")) {
      this.sql.exec("ALTER TABLE comments RENAME COLUMN snippetId TO surfaceId");
    }
    if (commentCols.includes("snippetTitle") && !commentCols.includes("surfaceTitle")) {
      this.sql.exec("ALTER TABLE comments RENAME COLUMN snippetTitle TO surfaceTitle");
    }

    const tables = this.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((t) => t.name as string);
    if (!tables.includes("snippets")) return;
    for (const r of this.sql.exec("SELECT * FROM snippets").toArray()) {
      const legacyHistory = JSON.parse((r.history as string) ?? "[]") as Array<{
        version: number;
        title: string;
        html: string;
        at: string;
      }>;
      const history: PostVersion[] = legacyHistory.map((h) => ({
        version: h.version,
        title: h.title,
        surfaces: [htmlSurface(h.html)],
        at: h.at,
      }));
      this.sql.exec(
        "INSERT OR IGNORE INTO posts (id, sessionId, title, surfaces, createdAt, updatedAt, version, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        r.id as string,
        r.sessionId as string,
        r.title as string,
        JSON.stringify([htmlSurface(r.html as string)]),
        r.createdAt as string,
        r.updatedAt as string,
        r.version as number,
        JSON.stringify(history),
      );
    }
    this.sql.exec("DROP TABLE snippets");
  }

  // 0.5.x workspaces stored a `surfaces` table with a `parts` column and
  // `comments.surfaceId/surfaceTitle`. Lift them into the posts model in place.
  private migrateToPosts() {
    const commentCols = this.sql
      .exec("SELECT name FROM pragma_table_info('comments')")
      .toArray()
      .map((c) => c.name as string);
    if (commentCols.includes("surfaceId") && !commentCols.includes("postId")) {
      this.sql.exec("ALTER TABLE comments RENAME COLUMN surfaceId TO postId");
    }
    if (commentCols.includes("surfaceTitle") && !commentCols.includes("postTitle")) {
      this.sql.exec("ALTER TABLE comments RENAME COLUMN surfaceTitle TO postTitle");
    }

    const tables = this.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((t) => t.name as string);
    if (!tables.includes("surfaces")) return;
    for (const r of this.sql.exec("SELECT * FROM surfaces").toArray()) {
      // Re-key the history blob: 0.5.x stored each version's blocks under
      // `parts`, but the posts model reads them as `surfaces`. Copying the blob
      // verbatim would leave inner `parts` keys that readers (older-version
      // views, asset GC) see as `undefined`. Mirror storage.ts liftPost so the
      // SQLite and JSON backends stay in lockstep.
      const history = (
        JSON.parse((r.history as string) ?? "[]") as Array<Record<string, unknown>>
      ).map(({ parts, ...rest }) => ({ ...rest, surfaces: parts ?? [] }));
      this.sql.exec(
        "INSERT OR IGNORE INTO posts (id, sessionId, title, surfaces, createdAt, updatedAt, version, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        r.id as string,
        r.sessionId as string,
        r.title as string,
        r.parts as string,
        r.createdAt as string,
        r.updatedAt as string,
        r.version as number,
        JSON.stringify(history),
      );
    }
    this.sql.exec("DROP TABLE surfaces");
  }

  // One-time migration: assign stable ids to surfaces in existing posts that
  // were written before surface ids existed. Gated on a settings sentinel so
  // it only runs once per workspace; idempotent and safe to retry.
  private migrateSurfaceIds() {
    const rows = this.sql
      .exec("SELECT value FROM settings WHERE key = 'surfaceIdsMigrated'")
      .toArray();
    if (rows.length > 0 && rows[0]?.value === "1") return;
    for (const r of this.sql.exec("SELECT id, surfaces, history FROM posts").toArray()) {
      const surfaces = normalizeSurfaceIds(JSON.parse(r.surfaces as string) as Surface[]);
      const history = (JSON.parse(r.history as string) as PostVersion[]).map((h) => ({
        ...h,
        surfaces: normalizeSurfaceIds(h.surfaces),
      }));
      this.sql.exec(
        "UPDATE posts SET surfaces = ?, history = ? WHERE id = ?",
        JSON.stringify(surfaces),
        JSON.stringify(history),
        r.id,
      );
    }
    this.sql.exec(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('surfaceIdsMigrated', '1')",
    );
  }

  // Earlier versions used to live in one JSON array in posts.history. A row has a
  // size ceiling on a Durable Object, and up to HISTORY_LIMIT copies of a large
  // document would hit it, so each version is its own post_versions row. The old
  // column stays, always '[]': a deploy rolled back to older code still runs, and
  // whatever that code writes there is lifted on the next boot. Reads one post at
  // a time so a large workspace never has every history in memory; insert before
  // clear, so an interrupted run just repeats.
  private migrateHistoryToVersions() {
    for (const { id } of this.sql.exec("SELECT id FROM posts WHERE history != '[]'").toArray()) {
      const row = this.sql.exec("SELECT history FROM posts WHERE id = ?", id).one();
      for (const v of JSON.parse(row.history as string) as PostVersion[]) {
        this.insertVersion(id as string, v);
      }
      this.sql.exec("UPDATE posts SET history = '[]' WHERE id = ?", id);
    }
  }

  // A version's content never changes, so re-inserting one is a no-op.
  private insertVersion(postId: string, v: PostVersion) {
    this.sql.exec(
      "INSERT OR IGNORE INTO post_versions (postId, version, title, surfaces, at) VALUES (?, ?, ?, ?, ?)",
      postId,
      v.version,
      v.title,
      JSON.stringify(v.surfaces),
      v.at,
    );
  }

  // Attach each post's earlier versions, oldest first, in one query for the whole
  // page of rows. The version bound hides the row updatePost writes just ahead of
  // the update it belongs to.
  private rowsToPosts(rows: Record<string, SqlStorageValue>[]): Post[] {
    const posts = new Map(rows.map((r) => [r.id as string, this.rowToPost(r)]));
    const revised = [...posts.values()].filter((p) => p.version > 1).map((p) => p.id);
    if (revised.length > 0) {
      const versions = this.sql.exec(
        "SELECT * FROM post_versions WHERE postId IN (SELECT value FROM json_each(?)) ORDER BY postId, version",
        JSON.stringify(revised),
      );
      for (const r of versions.toArray()) {
        const post = posts.get(r.postId as string)!;
        if ((r.version as number) >= post.version) continue;
        post.history.push({
          version: r.version as number,
          title: r.title as string,
          surfaces: JSON.parse(r.surfaces as string) as Surface[],
          at: r.at as string,
        });
      }
    }
    return [...posts.values()];
  }

  private rowToSession(r: Record<string, SqlStorageValue>): Session {
    return {
      id: r.id as string,
      agent: r.agent as string,
      title: (r.title as string) ?? null,
      cwd: (r.cwd as string) ?? null,
      createdAt: r.createdAt as string,
      lastActiveAt: r.lastActiveAt as string,
      agentSeq: (r.agentSeq as number) ?? 0,
    };
  }

  private rowToPost(r: Record<string, SqlStorageValue>): Post {
    return {
      id: r.id as string,
      sessionId: r.sessionId as string,
      title: r.title as string,
      surfaces: JSON.parse(r.surfaces as string) as Surface[],
      createdAt: r.createdAt as string,
      updatedAt: r.updatedAt as string,
      version: r.version as number,
      history: [],
    };
  }

  // The BLOB comes back as an ArrayBuffer (real DO) or a Uint8Array
  // (node:sqlite); `new Uint8Array(raw)` copies from either into a fresh array.
  private rowToAsset(r: Record<string, SqlStorageValue>): Asset {
    const raw = r.data as ArrayBuffer | Uint8Array;
    return {
      id: r.id as string,
      sessionId: r.sessionId as string,
      kind: r.kind as Asset["kind"],
      contentType: r.contentType as string,
      byteLength: r.byteLength as number,
      filename: (r.filename as string) ?? null,
      data: new Uint8Array(raw),
      createdAt: r.createdAt as string,
      lastAccessedAt: r.lastAccessedAt as string,
    };
  }

  private rowToComment(r: Record<string, SqlStorageValue>): Comment {
    let anchor: Comment["anchor"] | undefined;
    if (typeof r.anchor === "string" && r.anchor) {
      try {
        anchor = JSON.parse(r.anchor) as Comment["anchor"];
      } catch {
        anchor = undefined;
      }
    }
    return {
      id: r.id as string,
      seq: r.seq as number,
      sessionId: r.sessionId as string,
      postId: (r.postId as string) ?? null,
      postTitle: (r.postTitle as string) ?? null,
      author: r.author as string,
      text: r.text as string,
      createdAt: r.createdAt as string,
      ...(anchor && { anchor }),
    };
  }

  // --- sessions ---

  async listSessions() {
    return this.sql
      .exec("SELECT * FROM sessions ORDER BY lastActiveAt DESC")
      .toArray()
      .map((r) => this.rowToSession(r));
  }

  async getSession(id: string) {
    const rows = this.sql.exec("SELECT * FROM sessions WHERE id = ?", id).toArray();
    return rows.length > 0 ? this.rowToSession(rows[0]) : null;
  }

  async createSession(input: CreateSessionInput) {
    const now = new Date().toISOString();
    const session: Session = {
      id: newId(),
      agent: reservedAgent(stripNul(input.agent).trim() || "agent"),
      title: stripNul(input.title)?.trim() || null,
      cwd: stripNul(input.cwd ?? null),
      createdAt: now,
      lastActiveAt: now,
      agentSeq: 0,
    };
    this.sql.exec(
      "INSERT INTO sessions (id, agent, title, cwd, createdAt, lastActiveAt, agentSeq) VALUES (?, ?, ?, ?, ?, ?, 0)",
      session.id,
      session.agent,
      session.title,
      session.cwd,
      session.createdAt,
      session.lastActiveAt,
    );
    return session;
  }

  async renameSession(id: string, title: string) {
    const session = await this.getSession(id);
    if (!session) return null;
    session.title = stripNul(title).trim() || null;
    this.sql.exec("UPDATE sessions SET title = ? WHERE id = ?", session.title, id);
    return session;
  }

  async removeSession(id: string) {
    if (!(await this.getSession(id))) return false;
    this.sql.exec("DELETE FROM comments WHERE sessionId = ?", id);
    this.sql.exec(
      "DELETE FROM post_versions WHERE postId IN (SELECT id FROM posts WHERE sessionId = ?)",
      id,
    );
    this.sql.exec("DELETE FROM posts WHERE sessionId = ?", id);
    this.sql.exec("DELETE FROM trace_steps WHERE sessionId = ?", id);
    // Posts are gone, so referencedAssetIds now reflects survivors only:
    // drop this session's own assets except any a surviving surface still
    // points at (assets are content-addressed and may be shared across sessions).
    this.invalidateAssetRefs();
    const referenced = this.referencedAssetIds();
    for (const r of this.sql.exec("SELECT id FROM assets WHERE sessionId = ?", id).toArray()) {
      const aid = r.id as string;
      if (!referenced.has(aid)) this.sql.exec("DELETE FROM assets WHERE id = ?", aid);
    }
    this.sql.exec("DELETE FROM sessions WHERE id = ?", id);
    return true;
  }

  private touch(sessionId: string) {
    this.sql.exec(
      "UPDATE sessions SET lastActiveAt = ? WHERE id = ?",
      new Date().toISOString(),
      sessionId,
    );
  }

  async markAgentSeen(sessionId: string, seq: number) {
    this.sql.exec(
      "UPDATE sessions SET agentSeq = ? WHERE id = ? AND agentSeq < ?",
      seq,
      sessionId,
      seq,
    );
  }

  // --- settings ---

  async getSetting(key: string) {
    const rows = this.sql.exec("SELECT value FROM settings WHERE key = ?", key).toArray();
    return rows.length ? (rows[0].value as string) : null;
  }

  async setSetting(key: string, value: string) {
    this.sql.exec(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      stripNul(key),
      stripNul(value),
    );
  }

  // --- surfaces ---

  async listPosts(sessionId?: string) {
    const rows =
      sessionId === undefined
        ? this.sql.exec("SELECT * FROM posts ORDER BY createdAt ASC").toArray()
        : this.sql
            .exec("SELECT * FROM posts WHERE sessionId = ? ORDER BY createdAt ASC", sessionId)
            .toArray();
    return this.rowsToPosts(rows);
  }

  async countPostsBySession() {
    const counts = new Map<string, number>();
    for (const row of this.sql
      .exec("SELECT sessionId, COUNT(*) AS count FROM posts GROUP BY sessionId")
      .toArray()) {
      counts.set(row.sessionId as string, row.count as number);
    }
    return counts;
  }

  async listRecentPosts(limit: number) {
    // ISO timestamps only have millisecond precision, so bulk writes frequently
    // tie. Make LIMIT membership deterministic across SQLite versions and match
    // JsonFileStore: among equal timestamps, the later insertion wins.
    const rows = this.sql
      .exec("SELECT * FROM posts ORDER BY updatedAt DESC, rowid DESC LIMIT ?", limit)
      .toArray();
    return this.rowsToPosts(rows);
  }

  async getPost(id: string) {
    const rows = this.sql.exec("SELECT * FROM posts WHERE id = ?", id).toArray();
    return this.rowsToPosts(rows)[0] ?? null;
  }

  async createPost(input: CreatePostInput) {
    if (!(await this.getSession(input.sessionId))) return null;
    const now = new Date().toISOString();
    const post: Post = {
      id: newId(),
      sessionId: input.sessionId,
      title: stripNul(input.title)?.trim() || "Untitled",
      surfaces: normalizeSurfaceIds(input.surfaces),
      createdAt: now,
      updatedAt: now,
      version: 1,
      history: [],
    };
    this.sql.exec(
      "INSERT INTO posts (id, sessionId, title, surfaces, createdAt, updatedAt, version, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      post.id,
      post.sessionId,
      post.title,
      JSON.stringify(post.surfaces),
      post.createdAt,
      post.updatedAt,
      post.version,
      "[]",
    );
    this.touch(input.sessionId);
    this.addAssetRefs(input.surfaces);
    return post;
  }

  async updatePost(id: string, patch: UpdatePostInput) {
    // Compare-and-set: the expected-version guard makes two concurrent
    // updates serializable without a read-then-write gap. Only one UPDATE
    // can match the WHERE clause; the loser sees 0 rows affected and retries
    // with the now-current version.
    for (let attempt = 0; attempt < 4; attempt++) {
      const post = await this.getPost(id);
      if (!post) return null;
      const expectedVersion = post.version;
      const outgoing: PostVersion = {
        version: post.version,
        title: post.title,
        surfaces: post.surfaces,
        at: post.updatedAt,
      };
      const history = [...post.history, outgoing].slice(-HISTORY_LIMIT);
      const title =
        patch.title !== undefined ? stripNul(patch.title).trim() || post.title : post.title;
      const surfaces =
        patch.surfaces !== undefined ? normalizeSurfaceIds(patch.surfaces) : post.surfaces;
      const version = post.version + 1;
      const updatedAt = new Date().toISOString();
      // Save the outgoing version first: a crash between the two statements then
      // leaves a harmless extra row instead of losing the version.
      this.insertVersion(id, outgoing);
      this.sql.exec(
        "UPDATE posts SET title = ?, surfaces = ?, updatedAt = ?, version = ? WHERE id = ? AND version = ?",
        title,
        JSON.stringify(surfaces),
        updatedAt,
        version,
        id,
        expectedVersion,
      );
      const affected = this.sql.exec("SELECT changes() AS n").one().n as number;
      if (affected > 0) {
        this.sql.exec(
          "DELETE FROM post_versions WHERE postId = ? AND version < ?",
          id,
          history[0].version,
        );
        this.touch(post.sessionId);
        if (patch.surfaces !== undefined) this.addAssetRefs(patch.surfaces);
        return { ...post, title, surfaces, version, updatedAt, history };
      }
      // Lost the race — retry with the now-current version.
    }
    return null;
  }

  async removePost(id: string) {
    if (!(await this.getPost(id))) return false;
    this.sql.exec("DELETE FROM comments WHERE postId = ?", id);
    this.sql.exec("DELETE FROM post_versions WHERE postId = ?", id);
    this.sql.exec("DELETE FROM posts WHERE id = ?", id);
    this.invalidateAssetRefs();
    return true;
  }

  // --- comments ---

  async listComments(query: CommentQuery) {
    const clauses: string[] = [];
    const params: SqlStorageValue[] = [];
    if (query.sessionId !== undefined) {
      clauses.push("sessionId = ?");
      params.push(query.sessionId);
    }
    if (query.postId !== undefined) {
      clauses.push("postId = ?");
      params.push(query.postId);
    }
    if (query.afterSeq !== undefined) {
      clauses.push("seq > ?");
      params.push(query.afterSeq);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.sql
      .exec(`SELECT * FROM comments ${where} ORDER BY seq ASC`, ...params)
      .toArray()
      .map((r) => this.rowToComment(r));
  }

  async createComment(input: CreateCommentInput) {
    if (!(await this.getSession(input.sessionId))) return null;
    const post = input.postId ? await this.getPost(input.postId) : null;
    const id = newId();
    const createdAt = new Date().toISOString();
    const author = stripNul(input.author).trim() || "user";
    const text = stripNul(input.text);
    this.sql.exec(
      "INSERT INTO comments (id, sessionId, postId, postTitle, author, text, createdAt, anchor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      input.sessionId,
      post?.id ?? null,
      post?.title ?? null,
      author,
      text,
      createdAt,
      input.anchor ? JSON.stringify(input.anchor) : null,
    );
    const seq = this.sql.exec("SELECT last_insert_rowid() AS seq").one().seq as number;
    this.touch(input.sessionId);
    return {
      id,
      seq,
      sessionId: input.sessionId,
      postId: post?.id ?? null,
      postTitle: post?.title ?? null,
      author,
      text,
      createdAt,
      ...(input.anchor && { anchor: input.anchor }),
    };
  }

  async removeComment(id: string) {
    const rows = this.sql.exec("SELECT * FROM comments WHERE id = ?", id).toArray();
    if (rows.length === 0) return null;
    const comment = this.rowToComment(rows[0]);
    this.sql.exec("DELETE FROM comments WHERE id = ?", id);
    this.touch(comment.sessionId);
    return comment;
  }

  // --- trace ---

  private rowToTraceStep(r: Record<string, SqlStorageValue>): TraceStep {
    const step: TraceStep = { label: r.label as string };
    if (r.kind != null) step.kind = r.kind as string;
    if (r.detail != null) step.detail = r.detail as string;
    if (r.ts != null) step.ts = r.ts as string;
    return step;
  }

  async listTrace(sessionId: string) {
    return this.sql
      .exec(
        "SELECT kind, label, detail, ts FROM trace_steps WHERE sessionId = ? ORDER BY seq ASC",
        sessionId,
      )
      .toArray()
      .map((r) => this.rowToTraceStep(r));
  }

  async setTrace(sessionId: string, steps: TraceStep[]) {
    this.sql.exec("DELETE FROM trace_steps WHERE sessionId = ?", sessionId);
    let seq = 0;
    for (const raw of steps) {
      const s = stripNulStep(raw);
      this.sql.exec(
        "INSERT INTO trace_steps (sessionId, seq, kind, label, detail, ts) VALUES (?, ?, ?, ?, ?, ?)",
        sessionId,
        seq++,
        s.kind ?? null,
        s.label,
        s.detail ?? null,
        s.ts ?? null,
      );
    }
  }

  // --- assets ---

  private referencedAssetIds(): Set<string> {
    if (this.assetRefCache) return this.assetRefCache;
    const out = new Set<string>();
    for (const table of ["posts", "post_versions"]) {
      for (const r of this.sql.exec(`SELECT surfaces FROM ${table}`).toArray()) {
        collectAssetIds(JSON.parse(r.surfaces as string) as Surface[], out);
      }
    }
    this.assetRefCache = out;
    return out;
  }

  // Fold a freshly-written surfaces list into the cache. If the cache hasn't
  // been built yet, skip — the next referencedAssetIds() reads the post from
  // disk and picks it up. Only mutates a populated cache.
  private addAssetRefs(surfaces: Surface[]): void {
    if (this.assetRefCache) collectAssetIds(surfaces, this.assetRefCache);
  }

  private invalidateAssetRefs(): void {
    this.assetRefCache = undefined;
  }

  async putAsset(input: CreateAssetInput) {
    if (!(await this.getSession(input.sessionId))) return null;
    // Content-addressed: identical bytes dedupe to the existing blob (idempotent
    // upload), keeping its original session and createdAt; we just warm it.
    const id = await hashAssetId(input.data);
    if (await this.getAsset(id)) {
      await this.touchAsset(id);
      this.touch(input.sessionId);
      return (await this.getAsset(id))!;
    }
    const referenced = this.referencedAssetIds();
    const candidates = this.sql
      .exec("SELECT id, byteLength, lastAccessedAt FROM assets")
      .toArray()
      .map((r) => ({
        id: r.id as string,
        byteLength: r.byteLength as number,
        lastAccessedAt: r.lastAccessedAt as string,
        referenced: referenced.has(r.id as string),
      }));
    for (const id of selectEvictions(
      candidates,
      input.data.byteLength,
      MAX_WORKSPACE_ASSET_BYTES,
    )) {
      this.sql.exec("DELETE FROM assets WHERE id = ?", id);
    }
    const now = new Date().toISOString();
    const asset: Asset = {
      id,
      sessionId: input.sessionId,
      kind: input.kind,
      contentType: stripNul(input.contentType),
      byteLength: input.data.byteLength,
      filename: stripNul(input.filename ?? null),
      data: input.data,
      createdAt: now,
      lastAccessedAt: now,
    };
    // Bind the blob as an ArrayBuffer (the SqlStorageValue type); the shim
    // adapts it to a Uint8Array for node:sqlite.
    const buf = asset.data.buffer.slice(
      asset.data.byteOffset,
      asset.data.byteOffset + asset.data.byteLength,
    ) as ArrayBuffer;
    this.sql.exec(
      "INSERT INTO assets (id, sessionId, kind, contentType, byteLength, filename, data, createdAt, lastAccessedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      asset.id,
      asset.sessionId,
      asset.kind,
      asset.contentType,
      asset.byteLength,
      asset.filename,
      buf,
      asset.createdAt,
      asset.lastAccessedAt,
    );
    this.touch(input.sessionId);
    return asset;
  }

  async getAsset(id: string) {
    const rows = this.sql.exec("SELECT * FROM assets WHERE id = ?", id).toArray();
    return rows.length > 0 ? this.rowToAsset(rows[0]) : null;
  }

  async touchAsset(id: string) {
    this.sql.exec(
      "UPDATE assets SET lastAccessedAt = ? WHERE id = ?",
      new Date().toISOString(),
      id,
    );
  }

  async listAssets(sessionId: string) {
    return this.sql
      .exec("SELECT * FROM assets WHERE sessionId = ?", sessionId)
      .toArray()
      .map((r) => this.rowToAsset(r));
  }

  async removeAsset(id: string) {
    if (!(await this.getAsset(id))) return false;
    this.sql.exec("DELETE FROM assets WHERE id = ?", id);
    return true;
  }

  async isAssetReferenced(id: string) {
    return this.referencedAssetIds().has(id);
  }

  // One-time bulk import to migrate another backend's data into this database
  // (see server/sqliteStorage.ts → migrateJsonToSqlite). The method name predates
  // the workspace terminology; keep it as public API. Every field is written
  // verbatim — ids, versions, history, the comment `seq` and `agentSeq` the
  // feedback cursor keys on, asset bytes — so identity survives the copy.
  // Wrapped in a transaction so a crash mid-copy rolls back to an empty db
  // rather than a half-migrated workspace. Intended for an empty database; the
  // caller gates on that. Only ever runs through the node:sqlite adapter.
  importBoard(snapshot: WorkspaceSnapshot): void {
    this.sql.exec("BEGIN");
    try {
      for (const s of snapshot.sessions) {
        this.sql.exec(
          "INSERT INTO sessions (id, agent, title, cwd, createdAt, lastActiveAt, agentSeq) VALUES (?, ?, ?, ?, ?, ?, ?)",
          s.id,
          s.agent,
          s.title,
          s.cwd,
          s.createdAt,
          s.lastActiveAt,
          s.agentSeq,
        );
      }
      for (const post of snapshot.posts ?? snapshot.surfaces ?? []) {
        this.sql.exec(
          "INSERT INTO posts (id, sessionId, title, surfaces, createdAt, updatedAt, version, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          post.id,
          post.sessionId,
          post.title,
          JSON.stringify(normalizeSurfaceIds(post.surfaces)),
          post.createdAt,
          post.updatedAt,
          post.version,
          "[]",
        );
        for (const h of post.history) {
          this.insertVersion(post.id, { ...h, surfaces: normalizeSurfaceIds(h.surfaces) });
        }
      }
      for (const c of snapshot.comments) {
        this.sql.exec(
          "INSERT INTO comments (seq, id, sessionId, postId, postTitle, author, text, createdAt, anchor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          c.seq,
          c.id,
          c.sessionId,
          c.postId ?? null,
          c.postTitle ?? null,
          c.author,
          c.text,
          c.createdAt,
          c.anchor ? JSON.stringify(c.anchor) : null,
        );
      }
      for (const t of snapshot.traces) {
        let seq = 0;
        for (const step of t.steps) {
          this.sql.exec(
            "INSERT INTO trace_steps (sessionId, seq, kind, label, detail, ts) VALUES (?, ?, ?, ?, ?, ?)",
            t.sessionId,
            seq++,
            step.kind ?? null,
            step.label,
            step.detail ?? null,
            step.ts ?? null,
          );
        }
      }
      for (const a of snapshot.assets) {
        const buf = a.data.buffer.slice(
          a.data.byteOffset,
          a.data.byteOffset + a.data.byteLength,
        ) as ArrayBuffer;
        this.sql.exec(
          "INSERT INTO assets (id, sessionId, kind, contentType, byteLength, filename, data, createdAt, lastAccessedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          a.id,
          a.sessionId,
          a.kind,
          a.contentType,
          a.byteLength,
          a.filename,
          buf,
          a.createdAt,
          a.lastAccessedAt,
        );
      }
      for (const { key, value } of snapshot.settings) {
        this.sql.exec(
          "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          key,
          value,
        );
      }
      this.sql.exec("COMMIT");
      this.invalidateAssetRefs();
    } catch (e) {
      this.sql.exec("ROLLBACK");
      throw e;
    }
  }
}
