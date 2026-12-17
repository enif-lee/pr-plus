/** Built MV3 UI fixture: node tests/e2e/conversation-images.mjs */
import assert from 'node:assert/strict';
import { Session } from 'pikabo';

const session = await Session.start({ extensionPath: process.cwd(), headless: true, viewport: { width: 1100, height: 700 } });
try {
  const page = session.page('page');
  const url = 'https://github.com/o/r/pull/1';
  await session.context.route(url + '**', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="en"><body><main>PR fixture</main></body></html>',
  }));
  const requests = [];
  await session.context.route('https://example.org/*.svg', route => {
    requests.push(() => route.fulfill({
      contentType: 'image/svg+xml', headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"></svg>',
    }));
  });
  await page.goto(url);
  await page.waitForSelector('[data-prp-content="1"]', { state: 'attached' });
  const worker = await session.worker();
  async function mount(number, image, count = 15) {
    await worker.evaluate(async ({ number, image, count }) => {
      const [tab] = await chrome.tabs.query({ url: 'https://github.com/o/r/*' });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [number, image, count],
        func: (number, image, count) => {
          const props = { open: true, loading: false, initialRoute: { page: 'conversation' }, prefs: { uiLanguage: 'en' },
            detail: { owner: 'o', repo: 'r', number, title: 'Image fixture',
              body: number === 5
                ? image + '<br>' + '<span>Reading position.</span><br>'.repeat(60)
                : image + '\n\n' + 'Reading position.\n\n'.repeat(40),
              author: 'alice', state: 'open', files: [], commits: [], reviews: [], reviewComments: [], reviewThreads: [],
              comments: Array.from({ length: count }, (_, i) => ({ id: i + 1, body: 'Comment ' + i, author: 'alice' })),
            } };
          if (!globalThis.imageFixture) {
            const host = document.createElement('div');
            document.documentElement.append(host);
            globalThis.imageFixture = globalThis.mountPrModal(host, props);
          } else globalThis.imageFixture.render(props);
        },
      });
    }, { number, image, count });
    await page.locator('.prp-conversation-virtual').waitFor({ timeout: 5000 });
    await page.waitForTimeout(300); // modal opening transition
  }
  const composer = '[data-row-key="composer"]';
  for (const [number, image, selector, expectedHeight] of [
    [1, '![fixture1](https://example.org/one.svg)', '.prp-card--desc .prp-md p:nth-child(20)', 0],
    [2, '![fixture2](https://example.org/two.svg)', composer, 0],
    // Switching CORS mode forces a new request even with a warm decoded image.
    [3, '<img crossorigin="anonymous" src="https://example.org/one.svg" alt="fixture3">', composer, 200],
    [4, '<img src="https://example.org/four.svg" alt="fixture4" width="160" height="100">', composer, 100],
    [5, '![fixture5](https://example.org/five.svg)', '.prp-card--desc .prp-md p span:nth-of-type(30)', 0],
  ]) {
    await mount(number, image);
    const marker = page.locator(selector);
    const img = page.locator('.prp-card--desc img[alt="fixture' + number + '"]');
    await marker.evaluate(el => {
      el.scrollIntoView({ block: 'start' });
      el.closest('.prp-conversation-virtual').scrollTop += 45;
    });
    await page.waitForFunction(() => document.querySelector('.prp-conversation-virtual').scrollTop > 0);
    await page.waitForFunction(() => document.querySelector('.prp-conversation-virtual').dataset.prpIsScrolling === '0');
    const before = (await marker.boundingBox()).y;
    const height = await img.evaluate(el => el.height);
    assert.equal(height, expectedHeight);
    assert.equal(requests.length, 1);
    await requests.shift()();
    await img.evaluate(el => el.decode());
    await page.waitForTimeout(250);
    const after = (await marker.boundingBox()).y;
    assert(Math.abs(after - before) <= 1, `image ${number} moved content from ${before} to ${after}`);
  }
  const scroller = page.locator('.prp-conversation-virtual');
  async function reload() {
    await page.reload();
    await page.waitForSelector('[data-prp-content="1"]', { state: 'attached' });
  }
  for (const [number, selector] of [
    [5, 'p span:nth-of-type(30)'],
    [1, 'p:nth-child(28)'],
  ]) {
    const image = `![fixture${number}](https://example.org/reload${number}.svg)`;
    const img = page.locator(`.prp-card--desc img[alt="fixture${number}"]`);
    const paragraph = page.locator('.prp-card--desc .prp-md ' + selector);
    await mount(number, image);
    await requests.shift()();
    await img.evaluate(el => el.decode());
    await paragraph.evaluate(p => p.scrollIntoView({ block: 'start' }));
    const beforeReload = (await paragraph.boundingBox()).y;
    await reload();
    await mount(number, image);
    assert(Math.abs((await paragraph.boundingBox()).y - beforeReload) <= 1);
    await requests.shift()();
    await img.evaluate(el => el.decode());
    await page.waitForTimeout(250);
    assert(Math.abs((await paragraph.boundingBox()).y - beforeReload) <= 1);
  }

  // The saved comment is outside the first virtual window and arrives later.
  await scroller.evaluate(el => el.scrollTop = el.scrollHeight);
  await page.waitForTimeout(350);
  const visibleComment = await scroller.evaluate(el => {
    const y = el.getBoundingClientRect().top + 16;
    return [...el.querySelectorAll('[data-row-key]')].find(row =>
      row.getBoundingClientRect().bottom > y
    ).dataset.rowKey;
  });
  assert.match(visibleComment, /^item:/);
  const comment = page.locator(`[data-row-key="${visibleComment}"]`);
  const commentY = (await comment.boundingBox()).y;
  await reload();
  await mount(1, '', 0);
  await mount(1, '', 13);
  await mount(1, '');
  assert(Math.abs((await comment.boundingBox()).y - commentY) <= 1);

  await reload();
  await mount(2, '');
  assert.equal(await scroller.evaluate(el => el.scrollTop), 0, 'different PR starts at the top');
  await scroller.evaluate(el => el.scrollTop = el.scrollHeight);
  await page.evaluate(() => history.replaceState(history.state, '', '#issuecomment-9'));
  await reload();
  await mount(2, '');
  const linked = page.locator('[data-row-key="item:c-9"]');
  const box = await scroller.boundingBox();
  const target = await linked.boundingBox();
  assert(target.y < box.y + box.height && target.y + target.height > box.y, 'comment link wins');
  console.log('PASS: delayed images, size cache, reload at paragraph and late comment, PR isolation and deep links');
} finally {
  await session.close();
}
