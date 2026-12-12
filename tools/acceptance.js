import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {programmeDesk} from '../programme/desk.js';
import {webDesk} from '../service/http.js';
import {trace, phases, stability, standard, waterfall} from './trace.js';
import {rehearsal} from './rehearse.js';
import {handoverScene} from './handover.js';

const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});

async function shelf(preset, work) {
  const desk = programmeDesk(':memory:');
  const running = webDesk(desk, resolve('dist', preset));
  running.listen(0, '127.0.0.1');
  await once(running, 'listening');
  const context = await browser.newContext({viewport: standard.viewport, isMobile: true, hasTouch: true, acceptDownloads: true});
  try {
    return await work({origin: 'http://127.0.0.1:' + running.address().port, context});
  } finally {
    await context.close();
    await new Promise((resolve, reject) => running.close(error => error ? reject(error) : resolve()));
    desk.close();
  }
}

async function verifyRehearsal(preset) {
  return shelf(preset, async ({origin, context}) => {
    const page = await context.newPage();
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    const monitor = await trace(context, page, origin);
    const result = await rehearsal(page, origin, monitor);
    assert.deepEqual(failures, []);
    const groups = phases(result.rows);
    const current = result.final.display;
    assert.equal(current.viewport, standard.viewport.width);
    assert.equal(current.content, current.viewport);
    assert.ok(stability(current.layout) <= .1);
    assert.ok(!groups.entry.audio && !groups.setup.audio && !groups.waveform.audio);
    assert.equal(groups.waveform.waveform.count, 1);
    for (const phase of ['unsafe-audio', 'safe-audio', 'archived']) {
      assert.equal(groups[phase].audio.count, 2);
      assert.equal(groups[phase].audio.failed, 0);
    }
    assert.deepEqual(result.rows.filter(row => row.phase === 'safe-audio' && row.category === 'audio')
      .map(row => row.path).sort(), ['/api/audio/chime/1.wav', '/api/audio/paving/1.wav']);
    assert.deepEqual(result.rows.filter(row => row.phase === 'review' && row.category === 'audio'), []);
    if (preset === 'split') {
      for (const [module, phase] of [['desk', 'setup'], ['graph', 'waveform'], ['audio', 'unsafe-audio'], ['release', 'review']]) {
        const chunk = manifest.split.find(entry => entry.sources.includes('console/' + module + '.js'));
        assert.ok(chunk?.url.startsWith('chunks/'));
        assert.ok(result.rows.some(row => row.path === '/' + chunk.url && row.phase === phase), module);
      }
    }
    return {groups, layout: stability(current.layout), initial: result.initial, final: result.final,
      original: result.original, timeline: waterfall(result.rows)};
  });
}

async function verifyHandover(preset) {
  return shelf(preset, async ({origin, context}) => {
    const arch = await context.newPage();
    const monitor = await trace(context, arch, origin);
    const result = await handoverScene(context, origin, monitor, preset, arch);
    const groups = phases(result.rows);
    assert.equal(groups['turn-audio'].audio.count, 2, 'receiver fetches exactly two tracks');
    assert.equal(groups['turn-audio'].audio.failed, 0);
    assert.equal(result.bytes <= 185000, true, 'receiver used ' + result.bytes + ' bytes');
    assert.equal(groups.handover?.audio?.count ?? 0, 0, 'handover itself fetches no new WAV');
    assert.equal(groups.return.audio.count, 2, 'restored page may replay the current scene');
    if (preset === 'split') {
      for (const module of ['desk', 'transport', 'audio']) {
        const chunk = manifest.split.find(entry => entry.sources.includes('console/' + module + '.js'));
        assert.ok(chunk?.url.startsWith('chunks/'));
        assert.ok(result.rows.some(row => row.path === '/' + chunk.url), module);
      }
      assert.ok(!result.rows.some(row => row.category === 'audio' && row.phase === 'handover'), 'no new WAV on handover');
    }
    return {groups, bytes: groups['turn-audio'].audio.wire, rawBytes: result.bytes,
      turnLabel: result.turnLabel, restoredLabel: result.restoredLabel, firstLabel: result.firstLabel,
      handoverMs: result.handoverMs, setupMs: result.setupMs, timeline: waterfall(result.rows)};
  });
}

try {
  const single = await verifyRehearsal('single');
  const split = await verifyRehearsal('split');
  assert.deepEqual(single.original, split.original);
  assert.ok(split.groups.entry.script.wire < single.groups.entry.script.wire * .62);
  const handedSingle = await verifyHandover('single');
  const handedSplit = await verifyHandover('split');
  assert.equal(handedSingle.turnLabel, handedSplit.turnLabel);
  assert.equal(handedSingle.restoredLabel, handedSplit.restoredLabel);
  assert.equal(handedSingle.firstLabel, handedSplit.firstLabel);
  assert.equal(handedSingle.restoredLabel, handedSingle.firstLabel);
  const full = {standard, chromium: browser.version(), single, split,
    handover: {single: handedSingle, split: handedSplit}};
  if (process.env.SOUND_REPORT) {
    const location = resolve(process.env.SOUND_REPORT);
    await mkdir(location, {recursive: true});
    await writeFile(resolve(location, 'trace.json'), JSON.stringify(full, null, 2) + '\n');
  }
  const summary = ({timeline, ...brief}) => ({...brief, requests: timeline.length});
  console.log(JSON.stringify({...full, single: summary(single), split: summary(split),
    handover: {single: summary(handedSingle), split: summary(handedSplit)}}, null, 2));
} finally {
  await browser.close();
}
