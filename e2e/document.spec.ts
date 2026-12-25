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

test("a complete document scrolls in its own frame and in-page links work", async ({
  page,
  server,
}) => {
  const post = await publish(server.url, { kind: "html", html: DOC });
  await page.goto(`${server.url}/session/${post.sessionId}`);
  const frame = page.locator(".card:not(#whatsNew) iframe");
  await expect(frame).toHaveClass("docframe");
  const doc = frame.contentFrame();
  await expect(doc.locator("#end")).not.toBeInViewport();
  expect(await doc.locator("body").evaluate((b) => getComputedStyle(b).padding)).toBe("0px");

  await doc.getByText("Jump").click();
  await expect(doc.locator("#end")).toBeInViewport();
  await expect(doc.getByText("Jump")).toBeInViewport(); // sticky nav
  // the bridge's late resize reports must not grow the frame to the content
  await page.waitForTimeout(500);
  expect((await frame.boundingBox())!.height).toBeLessThanOrEqual(900);
  expect(page.context().pages()).toHaveLength(1);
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
