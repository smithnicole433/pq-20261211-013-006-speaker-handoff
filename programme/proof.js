import {check, checkedPeak, whole, plain} from './contract.js';
import {epoch, frame, position, token} from './lease.js';

const tolerance = .004;
const maxFrames = 12 * 16000;

export function take(input, scene) {
  check(input.holder === scene, 'wrong_device', '交班编号与本展项不一致', 409);
  return {owner: token(input.owner, '本方编号'), epoch: epoch(input.epoch)};
}

export function handover(input, scenes) {
  const to = input.to;
  check(typeof to === 'string' && Object.hasOwn(scenes, to), 'missing_scene', '查不到接手展项', 404);
  return {to};
}

export function recovery(plan, input) {
  const reach = Math.max(plan.frames, 1);
  const where = position(input.position, reach);
  const at = frame(input.frame ?? where?.frame ?? 0, reach);
  return {frame: where ? where.frame : at, position: where, at};
}

export function audition(plan, input, at) {
  check(input.fingerprint === plan.fingerprint, 'old_mix', '试听过的音量设置已经变化', 409);
  check(input.full === true, 'incomplete', '请从头听完这版展次再确认', 409);
  check(Array.isArray(input.digests) && input.digests.length === 2 &&
    plan.tracks.every((track, i) => track.digest === input.digests[i]),
  'wrong_media', '试听音源与展厅计划不一致', 409);
  check(Array.isArray(input.peaks) && input.peaks.length === 2, 'bad_peaks', '试听缺少左右声道峰值');
  const peaks = input.peaks.map(checkedPeak);
  check(peaks.every((peak, side) => Math.abs(peak - plan.signal.peaks[side]) < tolerance),
    'mismatch', '实听峰值与当前计划不一致', 409);
  whole(input.frames, plan.frames, plan.frames, '试听采样数');
  return {fingerprint: plan.fingerprint, peaks, at, frames: input.frames, full: true};
}

export function release(scene, work, input, sequence, at) {
  const {rehearsal, plan, revision} = work;
  check(plan.signal.safe, 'too_loud', '展厅输出超出安全线，请调整后重听', 409);
  check(rehearsal?.fingerprint === plan.fingerprint, 'needs_audition', '请先试听并确认当前展次', 409);
  const name = plain(input.name, 64, '展次名称');
  return {key: scene + '-' + sequence, scene, revision, name, at, plan, rehearsal};
}

export function outline(record) {
  if (!record) return null;
  const {key, scene, revision, name, at, plan, rehearsal} = record;
  return {key, scene, revision, name, at, peaks: plan.signal.peaks, seconds: plan.frames / plan.sampleRate,
    heardAt: rehearsal?.at ?? null};
}

export function signed(record) {
  if (!record?.rehearsal) return null;
  const {key, name, rehearsal, plan} = record;
  return {key, name, at: rehearsal.at, peaks: rehearsal.peaks, frames: rehearsal.frames,
    fingerprint: plan.fingerprint};
}
