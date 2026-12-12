import {deskRequest, query, RemoteError} from './api.js';
import {action, block, h3, paragraph} from './nodes.js';

const operatorKey = 'soundscape-operator';

function identity() {
  try {
    const known = window.sessionStorage.getItem(operatorKey);
    if (known) return known;
    const fresh = crypto.randomUUID();
    window.sessionStorage.setItem(operatorKey, fresh);
    return fresh;
  } catch {
    return null;
  }
}

// Each touch screen keeps its own operator id, so two pages on the same shelf can be
// told apart while they share one speaker.
const own = identity();
const blank = {epoch: 0, holder: null, scene: null, since: null};

const host = document.getElementById('desk');
const cards = document.getElementById('programme');
const status = document.getElementById('status');
let opened;
let busy = false;
let pending;
let device = {...blank};
let listener;

function message(text, failure = false) {
  status.className = failure ? 'error' : '';
  status.textContent = text;
}

export function operator() {
  return own;
}

export function deviceState() {
  return {...device};
}

function refresh(state) {
  if (state) device = {...blank, ...state};
  return device;
}

function heldNow(id = opened?.id) {
  return Boolean(own) && device.holder === own && device.scene === id;
}

async function list() {
  const scenes = await query('scenes');
  cards.replaceChildren(block({class: 'board'}, ...scenes.map(scene => block({class: 'card'}, h3(scene.label),
    paragraph(scene.subtitle),
    paragraph(scene.latest ? '最近签发 · ' + scene.latest.name : '暂无已签展次', {class: 'desc'}),
    block({class: 'controls'}, action('打开调音台', () => open(scene.id), {'data-scene': scene.id}))))));
}

async function open(id) {
  opened?.controller.abort();
  listener?.suspend?.();
  listener = null;
  const controller = new AbortController();
  const slot = {id, controller};
  opened = slot;
  host.hidden = false;
  host.textContent = '正在载入展项…';
  const signal = controller.signal;
  try {
    const [module, data] = await Promise.all([
      import('./desk.js'),
      query('desk/' + id, signal),
      query('device', signal).then(refresh, () => null),
    ]);
    if (signal.aborted) return;
    slot.draw = module.editor(host, data, {
      signal,
      operator: own,
      send: (kind, input) => submit(slot, kind, input),
      device: () => ({...device}),
      listen: control => { listener = control; },
    });
  } catch (error) {
    if (!signal.aborted) host.textContent = error.message;
  }
}

async function submit(slot, kind, input) {
  if (busy || pending || slot !== opened) return null;
  pending = {slot, key: crypto.randomUUID(), kind, body: input};
  return settle();
}

async function settle() {
  if (!pending || busy) return;
  busy = true;
  const operation = pending;
  const {slot, kind, body, key} = operation;
  message('正在确认操作…');
  try {
    const result = await deskRequest(slot.id, kind, body, key);
    pending = null;
    refresh(result.device);
    if (kind === 'handover') listener?.stop?.('设备已交班');
    if (slot === opened) {
      const [data] = await Promise.all([query('desk/' + slot.id, slot.controller.signal),
        kind === 'issue' ? list() : null]);
      await slot.draw(data, kind, result);
    }
    if (kind === 'handover') message('办理已确认。设备已交班，只有接手方可以继续发声。');
    else if (kind === 'take' && result.reused) message('已找回原操作回执。');
    else if (kind === 'take' || kind === 'recover') {
      message(heldNow(slot.id) ? '办理已确认。已取得设备，可以继续试听。' : '办理已确认。本页尚未取得设备。');
    } else message(result.reused ? '已找回原操作回执。' : '办理已确认。');
    return result;
  } catch (error) {
    if (pending && error instanceof RemoteError && error.status < 500) pending = null;
    if (pending) {
      message('没有收到办理回执。', true);
      status.append(' ', action('核对原操作', settle, {class: 'alt'}));
    } else if (error.name !== 'AbortError') {
      if (error.details) refresh(error.details);
      message(error.message, true);
      if (error.code === 'stale_draft') {
        status.append(' ', action('查看当前工作版', () => open(slot.id), {class: 'alt'}));
      }
      if (['stale_device', 'device_busy', 'device_lost', 'device_not_held'].includes(error.code)) {
        status.append(' ', action('刷新设备与展项', () => open(slot.id), {class: 'alt'}));
      }
    }
    return null;
  } finally {
    busy = false;
  }
}

// Returning to a page re-reads who holds the speaker, so a tab that was left open while
// the other touch screen took over cannot keep sounding on an old claim.
async function revisit() {
  if (document.visibilityState !== 'visible') return;
  try {
    await refresh(await query('device'));
  } catch {
    return;
  }
  if (!heldNow() && listener) listener.suspend?.();
  else if (heldNow() && listener) listener(false);
}

window.soundscape = {device: deviceState, held: () => heldNow(), operator,
  refresh: () => query('device').then(refresh)};
document.addEventListener('visibilitychange', revisit);
window.addEventListener('pagehide', () => opened?.controller.abort(), {once: true});
list().catch(error => message(error.message, true));
query('device').then(refresh).catch(() => {});
