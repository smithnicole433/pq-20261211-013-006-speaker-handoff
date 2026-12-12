import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {programmeDesk} from '../programme/desk.js';
import {clock, local, measured, safe, scratch} from './harness.js';

const A = 'operator-arch-0001';
const B = 'operator-turn-0002';

function heard(desk, scene, revision, owner, key) {
  const plan = desk.desk(scene).plan;
  return desk.perform(scene, 'hear', key, {revision, ...measured(plan), owner});
}

function pass(desk, scene, owner, to, epoch, frame, key) {
  return desk.perform(scene, 'handover', key, {revision: 0, owner, to, epoch,
    position: {mode: 'paused', frame}});
}

test('a handed-over device only sounds for the receiver and keeps the stopped position', t => {
  const desk = local(t);
  const first = desk.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  assert.equal(first.device.holder, A);
  assert.equal(first.device.scene, 'arch');
  heard(desk, 'arch', 0, A, 'hear-arch-0001');
  const handed = pass(desk, 'arch', A, 'turn', first.device.epoch, 2200, 'pass-arch-0001');
  assert.equal(handed.device.holder, null);
  assert.equal(handed.device.scene, null);
  assert.equal(desk.desk('arch').resume.frame, 2200);
  assert.equal(desk.desk('arch').resume.last.peaks[0], handed.rehearsal.peaks[0]);
  const take = desk.perform('turn', 'take', 'take-turn-0002', {revision: 0, holder: 'turn', owner: B,
    epoch: handed.device.epoch});
  assert.equal(take.device.holder, B);
  assert.equal(take.device.scene, 'turn');
  assert.equal(take.resumed.carry.frame, 2200);
  assert.throws(() => heard(desk, 'arch', 0, A, 'hear-arch-late-1'), {code: 'device_lost'});
  heard(desk, 'turn', 0, B, 'hear-turn-0002');
  assert.throws(() => heard(desk, 'turn', 0, A, 'hear-turn-wrong-1'), {code: 'device_lost'});
  const back = pass(desk, 'turn', B, 'arch', take.device.epoch, 900, 'pass-turn-0003');
  const resume = desk.perform('arch', 'recover', 'recover-arch-0002', {revision: 0, owner: A,
    epoch: back.device.epoch, position: {mode: 'paused', frame: 900}});
  assert.equal(resume.device.holder, A);
  assert.equal(resume.device.scene, 'arch');
  assert.equal(resume.resumed.frame, 900);
  assert.equal(resume.resumed.last.peaks[0], handed.rehearsal.peaks[0]);
  assert.equal(resume.resumed.auditions.length, 1);
  assert.equal(resume.resumed.carried.from, 'turn');
});

test('a late reply for an old instruction cannot reclaim a passed device', t => {
  const desk = local(t);
  const start = desk.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  const stale = start.device.epoch;
  pass(desk, 'arch', A, 'turn', stale, 0, 'pass-arch-0001');
  const second = desk.perform('turn', 'take', 'take-turn-0002', {revision: 0, holder: 'turn', owner: B,
    epoch: stale + 1});
  assert.equal(second.device.holder, B);
  assert.throws(() => desk.perform('arch', 'take', 'take-arch-late-1', {revision: 0, holder: 'arch',
    owner: A, epoch: stale}), {code: 'stale_device'});
  assert.throws(() => desk.perform('arch', 'take', 'take-arch-late-2', {revision: 0, holder: 'arch',
    owner: B, epoch: second.device.epoch}), {code: 'device_busy'});
});

test('a signed receipt stays reachable after an interrupted listen and a return', t => {
  const desk = local(t);
  const first = desk.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  heard(desk, 'arch', 0, A, 'hear-arch-0001');
  const signed = desk.perform('arch', 'issue', 'issue-arch-0001', {revision: 0, name: '门楼早场'});
  const handed = pass(desk, 'arch', A, 'turn', first.device.epoch, 1200, 'pass-arch-0001');
  assert.equal(handed.handover.last.key, signed.exhibition.key);
  assert.equal(handed.handover.last.peaks[0], signed.exhibition.peaks[0]);
  const take = desk.perform('turn', 'take', 'take-turn-0002', {revision: 0, holder: 'turn', owner: B,
    epoch: handed.device.epoch});
  assert.equal(desk.desk('arch').rehearsal.full, true);
  const back = pass(desk, 'turn', B, 'arch', take.device.epoch, 2400, 'pass-turn-0003');
  const resume = desk.perform('arch', 'recover', 'recover-arch-0002', {revision: 0, owner: A,
    epoch: back.device.epoch});
  assert.equal(resume.resumed.last.key, 'arch-1');
  assert.equal(resume.resumed.last.peaks[1], signed.exhibition.peaks[1]);
  assert.equal(resume.resumed.frame, 2400);
  assert.equal(desk.show('arch-1').rehearsal.at, signed.exhibition.heardAt);
  assert.equal(desk.desk('arch').resume.last.key, 'arch-1');
  assert.equal(desk.desk('arch').rehearsal.at, signed.exhibition.heardAt);
});

test('a recover by the receiving scene reveals continuation and confirmed history only for itself', t => {
  const desk = local(t);
  const arch = desk.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  heard(desk, 'arch', 0, A, 'hear-arch-0001');
  const handed = pass(desk, 'arch', A, 'turn', arch.device.epoch, 900, 'pass-arch-0002');
  const turn = desk.perform('turn', 'take', 'take-turn-0002', {revision: 0, holder: 'turn', owner: B,
    epoch: handed.device.epoch});
  heard(desk, 'turn', 0, B, 'hear-turn-0002');
  assert.equal(desk.desk('turn').confirmed.length, 1);
  assert.equal(desk.desk('arch').confirmed.length, 1);
  const back = pass(desk, 'turn', B, 'arch', turn.device.epoch, 1200, 'pass-turn-0003');
  const restored = desk.perform('arch', 'recover', 'recover-arch-0003', {revision: 0, owner: A,
    epoch: back.device.epoch});
  assert.equal(restored.resumed.scene, 'arch');
  assert.equal(restored.resumed.frame, 1200);
  assert.equal(restored.resumed.last.peaks[0], desk.desk('arch').rehearsal.peaks[0]);
  assert.equal(desk.desk('turn').device, null);
  assert.equal(desk.desk('arch').device.holder, A);
  assert.equal(desk.desk('arch').resume.last.at, desk.desk('arch').rehearsal.at);
});

test('device ownership survives a restart and receipts replay without taking again', async t => {
  const path = join(await scratch(t), 'programme.sqlite');
  const first = programmeDesk(path, clock());
  let receipt;
  let handed;
  try {
    receipt = first.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
    handed = first.perform('arch', 'handover', 'pass-arch-0001', {revision: 0, owner: A, to: 'turn',
      epoch: receipt.device.epoch, position: {mode: 'paused', frame: 700}});
  } finally {
    first.close();
  }
  const again = local(t, path);
  assert.equal(again.desk('arch').resume.frame, 700);
  const replay = again.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  assert.deepEqual(replay.device, again.device());
  assert.equal(replay.reused, true);
  const taken = again.perform('turn', 'take', 'take-turn-0002', {revision: 0, holder: 'turn', owner: B,
    epoch: handed.device.epoch});
  assert.equal(taken.device.holder, B);
  assert.throws(() => again.perform('arch', 'recover', 'recover-arch-0001', {revision: 0, owner: A,
    epoch: taken.device.epoch}), {code: 'device_busy'});
});

test('the working mix still saves while the speaker is elsewhere, but cannot confirm a listen', t => {
  const desk = local(t);
  const first = desk.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  const handed = pass(desk, 'arch', A, 'turn', first.device.epoch, 0, 'pass-arch-0001');
  desk.perform('turn', 'take', 'take-turn-0002', {revision: 0, holder: 'turn', owner: B, epoch: handed.device.epoch});
  const saved = desk.perform('arch', 'save', 'save-arch-0002', {revision: 0, tracks: safe});
  assert.equal(saved.revision, 1);
  assert.throws(() => heard(desk, 'arch', 1, A, 'hear-arch-late-2'), {code: 'device_lost'});
  assert.throws(() => desk.perform('turn', 'take', 'take-turn-late-2', {revision: 0, holder: 'turn',
    owner: A, epoch: 1}), {code: 'stale_device'});
  assert.equal(desk.desk('turn').device.holder, B);
});

test('the original may undo its own pending handover before the receiver takes it', t => {
  const desk = local(t);
  const start = desk.perform('arch', 'take', 'take-arch-0001', {revision: 0, holder: 'arch', owner: A, epoch: 0});
  heard(desk, 'arch', 0, A, 'hear-arch-0001');
  const handed = pass(desk, 'arch', A, 'turn', start.device.epoch, 1400, 'pass-arch-0001');
  // The original cannot use a plain take to undo its own grant; only recover may.
  assert.throws(() => desk.perform('arch', 'take', 'take-arch-late-1', {revision: 0, holder: 'arch',
    owner: A, epoch: handed.device.epoch}), {code: 'device_busy'});
  const recall = desk.perform('arch', 'recover', 'recover-arch-0002', {revision: 0, owner: A,
    epoch: handed.device.epoch, frame: 1400});
  assert.equal(recall.device.holder, A);
  assert.equal(recall.device.scene, 'arch');
  assert.equal(recall.resumed.frame, 1400);
  assert.equal(recall.resumed.last.peaks[0], handed.rehearsal.peaks[0]);
  assert.throws(() => desk.perform('turn', 'recover', 'recover-turn-0003', {revision: 0, owner: B,
    epoch: recall.device.epoch}), {code: 'device_busy'});
});
