import {action, block, formSubmit, h3, node, paragraph} from './nodes.js';
import {heardLine, heardProof, resumeNotice} from './device.js';

function number(label, name, min, max, value) {
  return node('label', {}, label, node('input', {type: 'number', name, min, max, value, step: 1, required: true}));
}

function trackForm(detail, role, track) {
  const select = node('select', {name: 'source'}, ...detail.sources.filter(item => item.role === role)
    .map(item => node('option', {value: item.id}, item.label)));
  select.value = track.id;
  return node('fieldset', {'data-role': role},
    node('legend', {}, role === 'signal' ? '提示音' : '背景声'),
    node('label', {}, '声纹', select),
    number('音量 %', 'level', 20, 100, track.level),
    number('声像（左负右正）', 'pan', -100, 100, track.pan),
    number('延后毫秒', 'delay', 0, 600, track.delay));
}

export function editor(host, detail, actions) {
  const production = block({class: 'card', hidden: true, 'data-audience': true});
  const reading = block({class: 'card', hidden: true});
  const label = node('h2', {'data-desk': detail.id}, detail.label);
  const save = node('button', {type: 'submit', 'data-save': true}, '保存工作版');
  const revision = paragraph('工作版 ' + detail.revision, {'data-revision': true});
  const heard = paragraph('', {'data-heard': true});
  const board = block({class: 'board'});
  const lease = block({class: 'card', 'data-lease': true});
  let work = detail;
  let audition;
  let archive;
  let mounted;
  let played;
  let panel;
  let windowId = 0;
  let dirty = false;
  let control = null;
  let handed = null;

  const own = () => Boolean(actions.operator) && actions.device().holder === actions.operator;
  const mineHere = () => own() && actions.device().scene === work.id;

  const form = formSubmit(node('form', {}, board, block({class: 'controls'}, save)), async () => {
    const tracks = Array.from(board.querySelectorAll('fieldset'), group => {
      const value = key => group.querySelector('[name="' + key + '"]').value;
      return {id: value('source'), level: Number(value('level')), pan: Number(value('pan')), delay: Number(value('delay'))};
    });
    await actions.send('save', {tracks, revision: work.revision});
  });

  function restoreForm() {
    board.replaceChildren(...work.plan.tracks.map(track => trackForm(work, track.role, track)));
  }

  function where() {
    const at = control?.position?.();
    return at ? {mode: at.mode, frame: at.frame} : {mode: 'paused', frame: 0};
  }

  function applyDevice() {
    const state = actions.device();
    const held = mineHere();
    const foreign = Boolean(state.holder) && state.holder !== actions.operator;
    const targets = work.targets ?? [];
    const pick = node('select', {name: 'target', 'aria-label': '移交展项'},
      ...targets.map(item => node('option', {value: item.id}, item.label)));
    const buttons = block({class: 'controls'});
    if (held) {
      const handover = action('交班给另一展项', () => {
        if (!pick.value) return;
        actions.send('handover', {revision: work.revision, owner: actions.operator, to: pick.value,
          epoch: state.epoch, position: where()});
      }, {class: 'alt', 'data-handover': true});
      handover.disabled = !pick.value;
      buttons.append(handover, targets.length ? pick : paragraph('没有其他展项可交出设备。'));
    } else {
      buttons.append(action('取得设备', () => actions.send('take', {revision: work.revision,
        owner: actions.operator, holder: work.id, epoch: state.epoch}), {'data-take': true}));
    }
    if (!state.holder) {
      buttons.append(action('恢复本场', () => actions.send('recover', {revision: work.revision,
        owner: actions.operator, holder: work.id, epoch: state.epoch,
        position: where()}), {class: 'alt', 'data-recover': true}));
    }
    const line = held ? '设备在本场 · 可以试听' : foreign ? '设备在另一场 · 本页不能发声' : '设备空闲 · 取得后可试听';
    const resume = resumeNotice(work.resume, work.plan.sampleRate);
    const confirmed = work.confirmed?.length
      ? '已确认试听 · ' + work.confirmed.map(item => heardLine(item, work.plan.sampleRate)).join('；')
      : '已确认试听 · 暂无';
    lease.replaceChildren(h3('展厅音箱'), paragraph(line, {'data-lease-state': true,
      'data-held': String(held)}),
    paragraph('本场确认 · ' + heardProof(work.rehearsal, work.plan.sampleRate),
      {'data-proof': true}),
    paragraph(confirmed, {'data-confirmed': true}),
    ...(resume ? [paragraph(resume, {'data-resume': true})] : []), buttons);
  }

  form.addEventListener('input', () => {
    dirty = true;
    played?.(true);
    if (panel === 'archive' && mounted) mounted({...work, rehearsal: null}, false);
    heard.textContent = '请保存更改后试听这个工作版。';
  });

  function viewArea(next, area) {
    audition?.abort();
    archive?.abort();
    reading.hidden = reading !== area;
    production.hidden = production !== area;
    panel = next;
    const serial = ++windowId;
    const controller = new AbortController();
    const signal = AbortSignal.any([actions.signal, controller.signal]);
    area.textContent = '正在开启…';
    return {controller, signal, still: () => serial === windowId && !signal.aborted};
  }

  async function openListening(resume = null) {
    const next = viewArea('listening', reading);
    audition = next.controller;
    try {
      const {transport} = await import('./transport.js');
      if (next.still()) {
        control = transport(reading, work.plan, work.sources, {
          signal: next.signal,
          device: actions.device,
          operator: actions.operator,
          position: where,
          confirm: input => !dirty && actions.send('hear', {...input, revision: work.revision,
            ...(actions.operator ? {owner: actions.operator} : {})}),
        });
        played = control;
        control(dirty);
        control.restore(resume ?? handed ?? work.resume);
        actions.listen?.(control);
      }
    } catch (error) {
      if (next.still()) reading.textContent = error.message;
    }
  }

  async function openArchive() {
    const next = viewArea('archive', production);
    archive = next.controller;
    try {
      const {gallery} = await import('./release.js');
      if (next.still()) mounted = await gallery(production, dirty ? {...work, rehearsal: null} : work, {
        signal: next.signal, issue: name => actions.send('issue', {name, revision: work.revision}),
        device: actions.device, operator: actions.operator,
      });
    } catch (error) {
      if (next.still()) production.textContent = error.message;
    }
  }

  restoreForm();
  applyDevice();
  host.replaceChildren(label, paragraph(detail.subtitle, {class: 'desc'}),
    revision, heard, lease, block({class: 'workspace'}, form),
    block({class: 'controls'}, action('开启试听', () => openListening(), {'data-audition': true}),
      action('展次与签发', openArchive, {class: 'alt', 'data-gallery': true})), reading, production);
  return async (fresh, kind, result) => {
    const changed = fresh.revision !== work.revision;
    work = fresh;
    revision.textContent = '工作版 ' + work.revision;
    heard.textContent = work.rehearsal ? '当前版已有完整试听记录。' : '当前版尚待试听。';
    applyDevice();
    const regained = kind === 'take' || kind === 'recover' || kind === 'handover';
    if (regained && control) {
      if (kind === 'handover') control(true);
      else {
        actions.device().holder === actions.operator && actions.device().scene === work.id
          ? control(false) : control(true);
      }
    }
    if (kind === 'save') {
      dirty = false;
      handed = null;
      restoreForm();
      if (panel === 'listening') await openListening();
    }
    if (changed && panel === 'listening' && kind !== 'save') await openListening();
    if (panel === 'archive' && mounted) await mounted(work, kind === 'issue');
    if (result?.resumed) handed = result.resumed;
    if (result?.resumed && panel === 'listening' && control) control.restore(result.resumed);
    return result;
  };
}
