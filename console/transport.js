import {action, block, duration, h3, mixSummary, node, paragraph} from './nodes.js';
import {timings} from './positions.js';
import {resumeNotice} from './device.js';

export function transport(host, plan, sources, options) {
  const status = paragraph('等待试听', {'data-transport': true});
  const cursor = node('input', {type: 'range', min: 0, max: plan.frames, step: 1, value: 0, 'aria-label': '试听位置'});
  const meter = node('output', {'data-time': true}, duration(0, plan.sampleRate));
  const marks = block({});
  const schedule = block({});
  const proof = block({});
  const notice = block({'data-restored': true});
  const commands = block({class: 'controls'});
  const listen = action('从头试听', () => playback(0), {'data-listen': true});
  const resumeFrom = action('从定位点听', () => playback(Number(cursor.value)), {class: 'alt'});
  const pause = action('暂停', () => current?.pause(), {class: 'alt'});
  pause.disabled = true;
  commands.append(listen, resumeFrom, pause);

  const updateSchedule = timings(schedule, plan, jump);
  updateSchedule(0);
  let current;
  let blocked = false;
  let graph;
  let playing = false;
  let heard = null;

  function held() {
    if (!options.device || !options.operator) return true;
    const state = options.device();
    return state.holder === options.operator && state.scene === plan.scene;
  }

  async function playback(from) {
    if (blocked || options.signal.aborted) return;
    if (!held()) {
      fail(new Error('设备不在本场，请先取得设备。'));
      return;
    }
    try {
      if (!current) {
        const {player} = await import('./audio.js');
        if (options.signal.aborted || blocked) return;
        current ??= player(plan, {
          signal: options.signal, time: showFrame, state: showStatus, done: finish, error: fail,
        });
      }
      await current.play(from);
    } catch (error) {
      fail(error);
    }
  }

  function showFrame(frame) {
    cursor.value = frame;
    meter.value = duration(frame, plan.sampleRate);
    updateSchedule(frame);
  }

  function showStatus(text, ready) {
    status.classList.remove('error');
    status.textContent = text;
    playing = ready;
    pause.disabled = !ready || blocked;
    if (options.sounding) options.sounding(ready);
  }

  function fail(error) {
    if (options.signal.aborted) return;
    showStatus(error.message, false);
    status.classList.add('error');
  }

  function finish(result) {
    heard = result;
    proof.replaceChildren(paragraph('已完整试听 · 左 ' + result.peaks[0].toFixed(3) +
      ' / 右 ' + result.peaks[1].toFixed(3), {'data-measured': true}));
    if (options.confirm) {
      proof.append(action('记录本次试听', () => {
        if (!held()) {
          fail(new Error('设备已交班，本次试听不能确认。'));
          return;
        }
        options.confirm({...result, ...(options.device ? {epoch: options.device().epoch} : {})});
      }, {'data-confirm': true}));
    }
  }

  async function showGraph(track) {
    graph?.abort();
    const controller = new AbortController();
    graph = controller;
    const signal = AbortSignal.any([controller.signal, options.signal]);
    marks.textContent = '正在读取波形…';
    try {
      const {inspectTrack} = await import('./graph.js');
      if (signal.aborted) return;
      const choice = sources.find(entry => entry.id === track.id);
      await inspectTrack(marks, choice, signal, jump, track.startFrame);
    } catch (error) {
      if (!signal.aborted) marks.textContent = error.message;
    }
  }

  function jump(frame) {
    showFrame(frame);
    current?.seek(frame);
  }

  cursor.addEventListener('input', () => jump(Number(cursor.value)));
  const graphControls = plan.tracks.map(track => {
    const source = sources.find(item => item.id === track.id);
    return action('查看' + source.label + '波形', () => showGraph(track),
      {class: 'alt', 'data-graph': track.id});
  });
  host.replaceChildren(h3('试听检查'), mixSummary(plan), notice, status, commands,
    node('label', {}, '试听位置', cursor, meter), block({class: 'controls'}, ...graphControls), marks, schedule, proof);

  function showRestored(value) {
    if (!value) return;
    const line = resumeNotice(value, plan.sampleRate);
    notice.replaceChildren();
    if (line) notice.append(paragraph(line, {'data-resume': true}));
    if (value.carried) {
      notice.append(paragraph('接手时停声 · ' + duration(Number(value.carried.frame) || 0, plan.sampleRate) +
        '（由' + value.carried.from + '交班）'));
    }
    const frame = Number.isSafeInteger(value.frame) ? value.frame : value.position?.frame ?? 0;
    if (frame > 0) {
      showFrame(frame);
      notice.append(paragraph('可继续试听 · ' + duration(frame, plan.sampleRate), {'data-position': true}));
    }
    notice.hidden = !notice.childElementCount;
  }

  function lock(value) {
    blocked = value;
    if (blocked && playing) current?.pause();
    for (const button of [cursor, listen, resumeFrom]) button.disabled = blocked;
    pause.disabled = blocked || !playing;
    if (blocked) proof.replaceChildren();
  }

  // Losing the speaker ends the take without proof. A completed measurement only counts
  // after the whole timeline ran to its end for the operator still holding the device.
  function stop(reason = '设备已交班') {
    heard = null;
    current?.stop?.();
    lock(true);
    status.classList.remove('error');
    status.textContent = reason + '，本次试听未完成，确认已清除。';
    if (options.sounding) options.sounding(false);
  }

  // Another page may have handed the speaker over. Each page re-reads the book when it
  // is looked at again, so a reopened tab never sounds on a stale claim.
  function suspend() {
    heard = null;
    current?.pause?.();
    lock(true);
    status.textContent = '页面已离开，取得设备后可继续。';
    if (options.sounding) options.sounding(false);
  }

  const control = lock;
  control.restore = showRestored;
  control.stop = stop;
  control.suspend = suspend;
  control.position = () => ({mode: playing ? 'playing' : 'paused', frame: Number(cursor.value)});
  control.heard = () => heard;
  return control;
}

