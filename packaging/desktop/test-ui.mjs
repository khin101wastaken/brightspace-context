import { chromium } from 'playwright-core';
import { preview } from 'vite';
import assert from 'node:assert/strict';
const server = await preview({ preview: { host: '127.0.0.1', port: 4195, strictPort: true } });
let b;
try {
  b = await chromium.launch({ channel: 'chrome' });
  for (const [width, height, scale] of [
    [1586, 946, 1],
    [1101, 720, 1.25],
    [710, 560, 1],
    [360, 420, 1],
  ]) {
    const p = await b.newPage({
      viewport: { width, height },
      deviceScaleFactor: scale,
      reducedMotion: 'reduce',
    });
    p.setDefaultTimeout(2500);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e));
    const click = (s) => p.locator(s).first().click();
    const nav = (name) => click('nav [aria-label="' + name + '"]');
    await p.goto('http://127.0.0.1:4195/');
    for (const name of ['Library', 'Activity', 'Integrations', 'Settings']) {
      await nav(name);
      await p.locator('nav [aria-current=page][aria-label="' + name + '"]').waitFor();
      const overflow = await p.evaluate(() =>
        [...document.querySelectorAll('article,aside,main,nav')]
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.tagName),
      );
      assert.deepEqual(overflow, [], name + ' overflow at ' + width);
    }
    await click('button:has-text("Reduce motion")');
    await p.selectOption('select', 'Light');
    assert(await p.locator('html.light').count());
    await click('button:has-text("Sync & retrieval")');
    await click('button:has-text("Pause retrieval")');
    await nav('Activity');
    assert(await p.locator('button:has-text("Resume retrieval")').count());
    await click('button:has-text("Failed")');
    await click('.day button');
    assert(await p.locator('aside:has-text("timed out")').count());
    assert(!(await p.locator('.tools').count()));
    await click('button:has-text("All")');
    await click('#retrieve-lab');
    await click('.tools button');
    assert.equal(await p.innerText('aside strong'), 'Lab 3.ipynb');
    await click('.tools button');
    assert.match(await p.innerText('dialog'), /Data Science/);
    await p.keyboard.press('Escape');
    await p.fill('input[type=search]', 'Calculus');
    await p.selectOption('.find select', 'pdf');
    assert.equal(await p.locator('.child').count(), 2);
    await click('.child');
    await click('.preview');
    assert.match(await p.innerText('.preview'), /2\/2/);
    await p.keyboard.press('Escape');
    assert(await p.locator('.child:focus').count());
    await nav('Integrations');
    await click('button:has-text("Codex")');
    await click('button:has-text("Simulate registration")');
    assert.match(await p.locator('nav').textContent(), /Restart/);
    await p.goto('http://127.0.0.1:4195/?mode=signin');
    await nav('Integrations');
    await click('button:has-text("Simulate recovery")');
    assert(await p.locator('dd:has-text("Signed in")').count());
    await p.keyboard.press('Control+k');
    await p.fill('dialog input', 'Taylor series');
    await p.keyboard.press('Enter');
    assert.equal(await p.innerText('aside strong'), 'Taylor series notes.pdf');
    await p.keyboard.press('Escape');
    assert(await p.locator('#calc-series:focus').count());
    assert.deepEqual(errors, []);
    await p.close();
    console.log(width, 'pass');
  }
} finally {
  await b?.close();
  server.httpServer.close();
}
