import {DatabaseSync} from 'node:sqlite';
import {scenes} from '../media/sources.js';
import {details, programme} from './mix.js';
import {release, audition, outline, signed, handover, recovery, take} from './proof.js';
import {check, whole, Invalid} from './contract.js';

function exact(value) {
  if (Array.isArray(value)) return value.map(exact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, exact(value[key])]));
}

const idle = () => ({epoch: 0, holder: null, scene: null, since: null, carry: null});

function visibleDevice(state) {
  const {epoch, holder, scene, since} = state;
  return {epoch, holder, scene, since};
}

function recent(record) {
  if (!record) return null;
  const {key, name, at, peaks, frames, fingerprint} = record;
  return {key: key ?? null, name: name ?? null, at, peaks, frames, fingerprint};
}

const deviceActions = new Set(['take', 'handover', 'recover']);
const deviceCodes = new Set(['device_busy', 'device_lost', 'stale_device', 'device_not_held']);

export function programmeDesk(database, clock = () => new Date()) {
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS drafts (scene TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS exhibitions (
      scene TEXT NOT NULL, sequence INTEGER NOT NULL, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL,
      PRIMARY KEY(scene, sequence)
    );
    CREATE TABLE IF NOT EXISTS receipts (
      scene TEXT NOT NULL, request TEXT NOT NULL, input TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(scene, request)
    );
    CREATE TABLE IF NOT EXISTS stops (scene TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS device (slot INTEGER PRIMARY KEY, value TEXT NOT NULL);
  `);
  const draftRow = db.prepare('SELECT value FROM drafts WHERE scene=?');
  const draftWrite = db.prepare('INSERT INTO drafts VALUES (?,?) ON CONFLICT(scene) DO UPDATE SET value=excluded.value');
  const showOne = db.prepare('SELECT value FROM exhibitions WHERE key=?');
  const showAll = db.prepare('SELECT value FROM exhibitions WHERE scene=? ORDER BY sequence DESC');
  const last = db.prepare('SELECT sequence,value FROM exhibitions WHERE scene=? ORDER BY sequence DESC LIMIT 1');
  const published = db.prepare('SELECT 1 AS issued FROM exhibitions WHERE scene=? AND json_extract(value,\'$.revision\')=?');
  const add = db.prepare('INSERT INTO exhibitions VALUES (?,?,?,?)');
  const receiptRow = db.prepare('SELECT input,value FROM receipts WHERE scene=? AND request=?');
  const receiptWrite = db.prepare('INSERT INTO receipts VALUES (?,?,?,?)');
  const stopRow = db.prepare('SELECT value FROM stops WHERE scene=?');
  const stopWrite = db.prepare('INSERT INTO stops VALUES (?,?) ON CONFLICT(scene) DO UPDATE SET value=excluded.value');
  const deviceRow = db.prepare('SELECT value FROM device WHERE slot=1');
  const deviceWrite = db.prepare('INSERT INTO device VALUES (1,?) ON CONFLICT(slot) DO UPDATE SET value=excluded.value');
  const decode = row => row ? JSON.parse(row.value) : null;

  function device() {
    return decode(deviceRow.get()) ?? idle();
  }

  function store(state) {
    deviceWrite.run(JSON.stringify(state));
    return state;
  }

  function draft(id) {
    return decode(draftRow.get(id));
  }

  function list() {
    return Object.values(scenes).map(scene => ({
      id: scene.id, label: scene.label, subtitle: scene.subtitle,
      latest: outline(decode(last.get(scene.id))),
    }));
  }

  function latest(id) {
    check(Object.hasOwn(scenes, id), 'missing_scene', '查不到此展项', 404);
    return decode(last.get(id));
  }

  function receiptFor(id) {
    const current = draft(id);
    const issued = signed(latest(id));
    const kept = current?.rehearsal
      ? {key: null, name: null, at: current.rehearsal.at, peaks: current.rehearsal.peaks,
        frames: current.rehearsal.frames, fingerprint: current.rehearsal.fingerprint} : null;
    if (!issued) return kept;
    if (!kept) return issued;
    // Whichever confirmation was delivered most recently is the one the operator remembers.
    return Date.parse(kept.at) > Date.parse(issued.at) ? kept : issued;
  }

  function resumeFor(id) {
    const stop = decode(stopRow.get(id));
    return {
      scene: id,
      frame: stop?.frame ?? 0,
      position: stop?.position ?? null,
      stoppedAt: stop?.at ?? null,
      last: receiptFor(id),
      auditions: (draft(id)?.auditions ?? []).slice(-4).reverse().map(recent),
    };
  }

  function desk(id) {
    const state = device();
    return details(id, draft(id), outline(decode(last.get(id))),
      state.scene === id ? visibleDevice(state) : null, {
      held: owned(id),
      confirmed: (draft(id)?.auditions ?? []).slice(-4).reverse().map(recent),
      resume: resumeFor(id),
      targets: Object.values(scenes).filter(scene => scene.id !== id)
        .map(scene => ({id: scene.id, label: scene.label})),
    });
  }

  function owned(id) {
    const state = device();
    return state.holder !== null && state.scene === id;
  }

  function show(key) {
    const entry = decode(showOne.get(key));
    check(entry, 'missing_release', '查不到该展次', 404);
    return entry;
  }

  function history(id) {
    check(Object.hasOwn(scenes, id), 'missing_scene', '查不到此展项', 404);
    return showAll.all(id).map(row => outline(decode(row)));
  }

  function perform(id, action, request, input) {
    check(typeof request === 'string' && /^[A-Za-z0-9-]{8,80}$/u.test(request),
      'bad_request', '请提供展次办理编号', 400);
    check(Object.hasOwn(scenes, id), 'missing_scene', '查不到此展项', 404);
    const stamp = JSON.stringify(exact({action, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = receiptRow.get(id, request);
      if (previous) {
        check(previous.input === stamp, 'request_conflict', '该编号已用于另一笔办理', 409);
        const stored = decode(previous);
        db.exec('COMMIT');
        // A replay never re-applies the step. Report the ownership that stands now so a
        // late duplicate cannot make the speaker look like it belongs to old hands.
        return stored.device ? {...stored, device: visibleDevice(device()), reused: true} :
          {...stored, reused: true};
      }
      const current = desk(id);
      if (deviceActions.has(action)) return deviceStep(id, action, request, stamp, input, current);
      whole(input.revision, 0, Number.MAX_SAFE_INTEGER, '工作版号');
      check(input.revision === current.revision, 'stale_draft', '工作版已更新，请刷新查看', 409);
      const state = device();
      const now = clock().toISOString();
      const next = {revision: current.revision, plan: current.plan, rehearsal: current.rehearsal,
        auditions: current.auditions ?? []};
      let exhibition = null;
      if (action === 'save') {
        const fresh = programme(id, input.tracks);
        check(fresh.fingerprint !== current.plan.fingerprint, 'same_mix', '展次设置没有变化', 409);
        next.plan = fresh;
        next.revision++;
        next.rehearsal = null;
      } else if (action === 'hear') {
        holding(id, state, input);
        next.rehearsal = audition(current.plan, input, now);
        next.auditions = [...next.auditions, {key: null, name: null, at: now, peaks: next.rehearsal.peaks,
          frames: next.rehearsal.frames, fingerprint: current.plan.fingerprint}].slice(-8);
      } else {
        check(action === 'issue', 'missing_action', '没有这种办理', 404);
        check(!published.get(id, current.revision), 'already_issued', '这个工作版已有展次', 409);
        const sequence = (last.get(id)?.sequence ?? 0) + 1;
        exhibition = release(id, current, input, sequence, now);
        add.run(id, sequence, exhibition.key, JSON.stringify(exhibition));
      }
      draftWrite.run(id, JSON.stringify(next));
      const result = {revision: next.revision, signal: next.plan.signal, rehearsal: next.rehearsal,
        exhibition: outline(exhibition)};
      receiptWrite.run(id, request, stamp, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      if (error instanceof Invalid && deviceCodes.has(error.code)) {
        error.details = visibleDevice(device());
      }
      throw error;
    }
  }

  function holding(id, state, input) {
    if (state.epoch === 0) return;
    const ours = state.holder === input.owner && state.scene === id;
    check(ours, 'device_lost', '设备已交班，本场不能确认试听', 409);
    if (input.epoch !== undefined) {
      check(input.epoch === state.epoch, 'stale_device', '设备已换手，请重新取得设备', 409);
    }
  }

  function settle(id, request, stamp, result) {
    const written = {...result, device: visibleDevice(device()), reused: false};
    receiptWrite.run(id, request, stamp, JSON.stringify(written));
    db.exec('COMMIT');
    return written;
  }

  function revisionCheck(current, input) {
    if (input.revision === undefined) return current.revision;
    whole(input.revision, 0, Number.MAX_SAFE_INTEGER, '工作版号');
    check(input.revision === current.revision, 'stale_draft', '工作版已更新，请刷新查看', 409);
    return current.revision;
  }

  function resumeResult(id, request, stamp, current, now, extra = {}) {
    const resume = resumeFor(id);
    return settle(id, request, stamp, {revision: current.revision, signal: current.plan.signal,
      rehearsal: current.rehearsal, exhibition: null, resumed: {...resume, at: now, ...extra}});
  }

  function deviceStep(id, action, request, stamp, input, current) {
    const state = device();
    const now = clock().toISOString();
    revisionCheck(current, input);
    if (action === 'take') {
      const claim = take(input, id);
      check(!state.carry || state.carry.to === id, 'device_busy', '设备已交给另一方，请先交班或恢复原场', 409);
      const carry = state.carry?.to === id ? state.carry : null;
      // A handover names its receiver, so the named scene may claim even when its page
      // still shows an older epoch; the grant, not the page's clock, authorizes it.
      if (!carry) check(claim.epoch === state.epoch, 'stale_device', '设备已交给另一方，请刷新查看', 409);
      const ours = state.holder === claim.owner && state.scene === id;
      check(ours || state.holder === null, 'device_busy', '设备仍在另一场使用，请先交班或恢复原场', 409);
      store({epoch: state.epoch + 1, holder: claim.owner, scene: id, since: now, carry: null});
      const handed = carry ? {from: carry.from, at: carry.at, frame: carry.frame,
        position: carry.position, last: carry.last} : null;
      return resumeResult(id, request, stamp, current, now, {carry: handed});
    }
    if (action === 'handover') {
      check(state.holder === input.owner && state.scene === id, 'device_not_held', '本展项没有取得设备', 409);
      const pass = handover(input, scenes);
      check(pass.to !== id, 'wrong_device', '不能把设备交回本展项', 409);
      if (input.epoch !== undefined) {
        check(input.epoch === state.epoch, 'stale_device', '设备已换手，请刷新查看', 409);
      }
      const place = recovery(current.plan, input);
      stopWrite.run(id, JSON.stringify({scene: id, frame: place.frame, position: place.position, at: now}));
      // The interrupted page cannot close out its own take; the receiver inherits the
      // last confirmed receipt, never a measurement from the handover moment.
      const carry = {from: id, to: pass.to, at: now, frame: place.frame, position: place.position,
        last: receiptFor(id)};
      store({epoch: state.epoch + 1, holder: null, scene: null, since: now, carry});
      return settle(id, request, stamp, {revision: current.revision, signal: current.plan.signal,
        rehearsal: current.rehearsal, exhibition: null,
        handover: {from: id, to: pass.to, epoch: state.epoch + 1, at: now, frame: carry.frame,
          position: carry.position, last: carry.last}});
    }
    const restore = recovery(current.plan, input);
    check(input.owner, 'bad_input', '需要提供本方编号');
    const ours = state.holder === input.owner && state.scene === id;
    check(ours || state.holder === null, 'device_busy', '设备仍在另一场使用，请先交班或恢复原场', 409);
    const carried = state.carry?.to === id ? state.carry : null;
    const recall = !carried && state.carry?.from === id ? state.carry : null;
    // A pending handover names both sides: the receiver inherits the position, and the
    // original may undo its own handover. Each may do so without matching the newer
    // epoch its page has not seen yet; any other scene still has to catch up.
    if (input.epoch !== undefined && !ours && !carried && !recall) {
      check(input.epoch === state.epoch, 'stale_device', '设备已换手，请刷新查看', 409);
    }
    store({epoch: state.epoch + 1, holder: input.owner, scene: id, since: now, carry: null});
    return resumeResult(id, request, stamp, current, now, {
      frame: restore.position || recall ? restore.frame : (carried?.frame ?? restore.frame),
      position: restore.position ?? carried?.position ?? null,
      last: resumeFor(id).last,
      carried: carried ? {from: carried.from, at: carried.at, frame: carried.frame,
        position: carried.position} : null,
    });
  }

  return {list, desk, history, show, latest, device: () => visibleDevice(device()), perform,
    close: () => db.close()};
}
