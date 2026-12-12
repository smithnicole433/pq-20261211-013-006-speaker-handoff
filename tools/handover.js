import assert from 'node:assert/strict';

const exact = (page, attribute, value) =>
  page.locator('[data-' + attribute + (value ? '="' + value + '"' : '') + ']');

async function settled(page) {
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('办理已确认')
    || document.getElementById('status').textContent.includes('已找回原操作回执'));
}

async function operation(page, button, name, expected = 201) {
  const received = page.waitForResponse(response => response.url().endsWith('/' + name));
  await button.click();
  const reply = await received;
  assert.equal(reply.status(), expected, await reply.text());
  await settled(page);
  return reply.json();
}

async function rehear(page, scoped = page) {
  await exact(scoped, 'listen').click();
  await exact(scoped, 'measured').waitFor();
  return exact(scoped, 'measured').textContent();
}

async function openScene(page, origin, id) {
  await page.goto(origin, {waitUntil: 'load'});
  await exact(page, 'scene', id).click();
  await exact(page, 'desk', id).waitFor();
}

async function handTo(page, to) {
  await page.selectOption('[name="target"]', to);
  await page.locator('[data-handover]').click();
  await settled(page);
}

/**
 * Two touch screens share one speaker. The arch page completes and records one listen,
 * starts a second one, then hands the device to the turn page while sound is running.
 * Only the receiver may finish an audition; the interrupted one leaves no proof. When
 * the device returns, the arch page finds its stopped position and its old receipt.
 */
export async function handoverScene(context, origin, monitor, preset, existing = null) {
  const arch = existing ?? await context.newPage();
  await openScene(arch, origin, 'arch');
  await operation(arch, exact(arch, 'take'), 'take');
  await exact(arch, 'audition').click();
  const firstLabel = await rehear(arch);
  const first = await operation(arch, exact(arch, 'confirm'), 'hear');
  assert.equal(first.rehearsal.full, true);

  const turn = await context.newPage();
  await openScene(turn, origin, 'turn');
  await monitor.attach(turn);
  await exact(turn, 'take').waitFor();
  assert.equal(await exact(turn, 'lease-state').getAttribute('data-held'), 'false');

  // The arch page starts a second listen and names the turn page while sound runs.
  await exact(arch, 'listen').click();
  await arch.waitForFunction(() => document.querySelector('[data-transport]')?.textContent.includes('正在播放'));
  await arch.waitForTimeout(700);
  monitor.boundary('handover');
  const handoverAt = Date.now();
  await handTo(arch, 'turn');
  const handoverMs = Date.now() - handoverAt;
  await arch.waitForFunction(() => document.querySelector('[data-transport]')?.textContent.includes('未完成'));
  assert.equal(await exact(arch, 'measured').count(), 0, 'interrupted take must not prove a listen');
  assert.equal(await exact(arch, 'lease-state').getAttribute('data-held'), 'false');
  const cancels = await arch.request.get(origin + '/api/desk/arch').then(reply => reply.json());
  assert.equal(cancels.rehearsal.full, true, 'the earlier confirmed listen survives the interruption');

  // The receiver sets up and listens at once: its own settings are operable while the
  // handed-over page must not issue any fresh request for its old scene.
  const setupAt = Date.now();
  await exact(turn, 'take').click();
  await settled(turn);
  await turn.locator('[data-role="texture"] [name="level"]').fill('52');
  const saved = await operation(turn, exact(turn, 'save'), 'save');
  assert.equal(saved.signal.safe, true);
  const setupMs = Date.now() - setupAt;
  assert.ok(setupMs < 5000, 'next scene setup after handover took ' + setupMs + 'ms');
  await turn.waitForFunction(() =>
    document.querySelector('[data-lease-state]')?.getAttribute('data-held') === 'true');
  monitor.boundary('turn-audio');
  const before = monitor.rows().length;
  await exact(turn, 'audition').click();
  const turnLabel = await rehear(turn);
  const rows = monitor.rows().slice(before);
  const audio = rows.filter(row => row.category === 'audio');
  const chunks = rows.filter(row => row.category === 'script').map(row => row.path);
  assert.deepEqual(audio.map(row => row.path).sort(), ['/api/audio/flute/1.wav', '/api/audio/paving/1.wav']);
  const bytes = audio.reduce((sum, row) => sum + row.wire, 0);
  assert.ok(bytes <= 185000, 'turn listen fetched ' + bytes + ' bytes');
  assert.ok(audio.every(row => row.status === 200 && !row.error));
  const confirmed = await operation(turn, exact(turn, 'confirm'), 'hear');
  assert.equal(confirmed.rehearsal.full, true);

  // A late confirmation from the old page is refused: it no longer holds the speaker.
  const late = await arch.request.post(origin + '/api/desk/arch/hear', {
    headers: {'content-type': 'application/json', 'x-operation': 'late-arch-hear-1'},
    data: {revision: 0, full: true, frames: 1, peaks: [0, 0], digests: ['', ''], fingerprint: 'x'},
  });
  assert.equal(late.status(), 409);
  assert.equal((await late.json()).code, 'device_lost');

  // The speaker goes back; the same old page, never reloaded, restores its own scene.
  await handTo(turn, 'arch');
  monitor.boundary('return');
  assert.match(await exact(arch, 'proof').textContent(), /本场确认/u);
  assert.match(await exact(arch, 'resume').textContent(), /可继续试听/u);
  assert.match(await exact(arch, 'resume').textContent(), /原回执/u);
  await operation(arch, exact(arch, 'recover'), 'recover');
  await arch.waitForFunction(() =>
    document.querySelector('[data-lease-state]')?.getAttribute('data-held') === 'true');
  await exact(arch, 'audition').click();
  const restoredLabel = await rehear(arch);
  assert.equal(restoredLabel, firstLabel);

  // The old page's cancelled render does not disturb the restored measurement.
  await arch.waitForTimeout(300);
  assert.equal(await exact(arch, 'measured').textContent(), restoredLabel);
  assert.deepEqual(await arch.request.get(origin + '/api/desk/turn/past').then(reply => reply.json()), []);
  assert.equal(saved.rehearsal, null, 'a new mix needs its own audition');
  assert.equal((await arch.request.get(origin + '/api/exhibitions/arch-1')).status(), 404);
  const book = await arch.request.get(origin + '/api/desk/arch').then(reply => reply.json());
  assert.deepEqual(book.rehearsal.peaks, first.rehearsal.peaks, 'original receipt stays in the book');
  assert.equal(book.rehearsal.at, first.rehearsal.at);
  assert.equal(book.confirmed.length, 1);
  assert.equal(book.confirmed[0].at, first.rehearsal.at);
  return {rows: monitor.rows(), turnLabel, restoredLabel, firstLabel, first, bytes, carryBefore: before,
    chunks, preset, handoverMs, setupMs};
}
