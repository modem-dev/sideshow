import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const DOC = `<!doctype html><html><head><style>
body { margin: 0; font: 16px serif } nav { position: sticky; top: 0 } .tall { height: 6000px }
</style></head><body><nav><a href="#end">Jump</a></nav><div class="tall"></div><h2 id="end">End</h2></body></html>`;

async function publish(url: string, surface: Record<string, unknown>) {
  const res = await fetch(`${url}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Doc", agent: "e2e", surfaces: [surface] }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; sessionId: string };
}

const documentWith = (css: string, body: string) =>
  `<!doctype html><html><head><style>body{margin:0}${css}</style></head><body>${body}</body></html>`;

// NaN while a revision is swapping the frame, which no assertion accepts.
const boxHeight = async (frame: Locator) => Math.round((await frame.boundingBox())?.height ?? NaN);

async function open(page: Page, url: string, html: string) {
  const post = await publish(url, { kind: "html", html });
  await page.goto(`${url}/session/${post.sessionId}`);
  const frame = page.locator(".card:not(#whatsNew) iframe");
  await expect(frame).toHaveClass("docframe");
  return { post, frame, doc: frame.contentFrame() };
}

test("a tall document's card grows to fit it, and in-page links scroll the page", async ({
  page,
  server,
}) => {
  const { frame, doc } = await open(page, server.url, DOC);
  await expect.poll(() => boxHeight(frame)).toBeGreaterThan(6000);
  expect(await doc.locator("body").evaluate((b) => getComputedStyle(b).padding)).toBe("0px");
  await expect(doc.locator("#end")).not.toBeInViewport();
  await doc.getByText("Jump").click();
  await expect(doc.locator("#end")).toBeInViewport();
  expect(page.context().pages()).toHaveLength(1);
});

test("an in-page link clears the sticky header on a phone-sized window", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const { frame, doc } = await open(
    page,
    server.url,
    DOC.replace("</h2>", '</h2><div style="height:900px"></div>'),
  );
  await expect.poll(() => boxHeight(frame)).toBeGreaterThan(6900);
  const title = (await page.locator(".card:not(#whatsNew) .card-title").boundingBox())!;
  const expand = (await page.getByRole("button", { name: "Expand this surface" }).boundingBox())!;
  expect(expand.y).toBeLessThan(title.y + title.height); // beside the title, not on its own row
  await doc.getByText("Jump").click();
  await expect(doc.locator("#end")).toBeInViewport();
  const head = (await page.locator(".session-head").boundingBox())!;
  expect((await doc.locator("#end").boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height);
});

test("a short document's card shrinks to fit it, margins included", async ({ page, server }) => {
  const { frame } = await open(
    page,
    server.url,
    documentWith("body{margin:20px}p{margin:0;height:100px}", "<p>Short</p>"),
  );
  await expect.poll(() => boxHeight(frame)).toBeLessThan(145);
  expect(await boxHeight(frame)).toBeGreaterThanOrEqual(140);
});

test("a document that fills the window at least still fits its content", async ({
  page,
  server,
}) => {
  const { frame } = await open(
    page,
    server.url,
    documentWith("body{min-height:100vh}p{margin:0;height:2000px}", "<p>x</p>"),
  );
  await expect.poll(() => boxHeight(frame)).toBeGreaterThanOrEqual(2000);
  await page.waitForTimeout(1200);
  expect(await boxHeight(frame)).toBeLessThan(2005);
});

test("a document laid out from the window height scrolls in a fixed frame", async ({
  page,
  server,
}) => {
  const { frame, doc } = await open(
    page,
    server.url,
    documentWith(
      "nav{position:sticky;top:0}.hero{height:100vh}.rest{height:2000px}",
      '<nav><a href="#end">Jump</a></nav><div class="hero"></div><div class="rest"></div><h2 id="end">End</h2>',
    ),
  );
  await page.waitForTimeout(1500);
  expect(await boxHeight(frame)).toBeLessThanOrEqual(901);
  await doc.getByText("Jump").click();
  await expect(doc.locator("#end")).toBeInViewport();
  await expect(doc.getByText("Jump")).toBeInViewport(); // sticky nav
  expect(await boxHeight(frame)).toBeLessThanOrEqual(901);
});

test("a document that animates open keeps its fitted card", async ({ page, server }) => {
  const { frame, doc } = await open(
    page,
    server.url,
    documentWith(
      "#b{height:0;transition:height .6s}#b.on{height:1500px}",
      `<button onclick="b.className='on'">More</button><div id="b"></div>`,
    ),
  );
  await expect.poll(() => boxHeight(frame)).toBeLessThan(100);
  await doc.getByText("More").click();
  await expect.poll(() => boxHeight(frame)).toBeGreaterThan(1500);
  await page.waitForTimeout(800);
  expect(await boxHeight(frame)).toBeLessThan(1600);
});

test("a revised document is fitted afresh", async ({ page, server }) => {
  const body = (h: number) =>
    documentWith("body{min-height:100vh}", `<div style="height:${h}px">x</div>`);
  const { post, frame } = await open(page, server.url, body(3000));
  await expect.poll(() => boxHeight(frame)).toBeGreaterThanOrEqual(3000);
  await fetch(`${server.url}/api/posts/${post.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surfaces: [{ kind: "html", html: body(200) }] }),
  });
  await expect.poll(() => boxHeight(frame)).toBeLessThanOrEqual(901);
  // The version menu reloads the same frame, so the old height must not linger.
  const versions = page.locator("select.vbadge");
  await versions.selectOption("1");
  await expect.poll(() => boxHeight(frame)).toBeGreaterThanOrEqual(3000);
  await versions.selectOption("2");
  await expect.poll(() => boxHeight(frame)).toBeLessThanOrEqual(901);
});

test("a document expands to fill the viewer, scrolls there, and returns to its fitted card", async ({
  page,
  server,
}) => {
  const { frame, doc } = await open(page, server.url, DOC);
  await expect.poll(() => boxHeight(frame)).toBeGreaterThan(6000);
  const fitted = await boxHeight(frame);
  await page.getByRole("button", { name: "Expand this surface" }).click();
  await expect.poll(() => boxHeight(frame)).toBeLessThan(page.viewportSize()!.height);
  await doc.getByText("Jump").click();
  await expect(doc.locator("#end")).toBeInViewport();
  await expect(doc.getByText("Jump")).toBeInViewport(); // sticky nav
  await page.getByRole("button", { name: "Close expanded view" }).click();
  await expect.poll(() => boxHeight(frame)).toBe(fitted);
});

for (const surface of [
  {
    kind: "html",
    html: '<a href="#end">Jump</a><div style="height:3000px"></div><h2 id="end">End</h2>',
  },
  {
    kind: "html",
    html: DOC,
    document: false,
  },
]) {
  test(`in-page links in a wrapped surface stay in the page (${surface.html.slice(0, 9)})`, async ({
    page,
    server,
  }) => {
    const post = await publish(server.url, surface);
    await page.goto(`${server.url}/session/${post.sessionId}`);
    const frame = page.locator(".card:not(#whatsNew) iframe");
    await expect(frame).not.toHaveClass("docframe");
    await expect.poll(async () => (await frame.boundingBox())!.height).toBeGreaterThan(2500);
    await frame.contentFrame().getByText("Jump").click();
    await expect(frame.contentFrame().locator("#end")).toBeInViewport();
    expect(page.context().pages()).toHaveLength(1);
  });
}

test("a surface's script cannot scroll the page by itself", async ({ page, server }) => {
  const post = await publish(server.url, {
    kind: "html",
    html: `<div style="height:3000px">x</div><script>
      setInterval(() => parent.postMessage({ __sideshow: true, type: "scroll-to", top: 2500 }, "*"), 50)
    </script>`,
  });
  await page.goto(`${server.url}/session/${post.sessionId}`);
  const frame = page.locator(".card:not(#whatsNew) iframe");
  await expect.poll(async () => (await frame.boundingBox())!.height).toBeGreaterThan(2500);
  const before = (await frame.boundingBox())!.y;
  await page.waitForTimeout(300);
  expect((await frame.boundingBox())!.y).toBe(before);
});
