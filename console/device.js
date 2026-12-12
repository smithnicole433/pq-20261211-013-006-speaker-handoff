import {duration} from './nodes.js';

function clock(stamp) {
  if (!stamp) return '尚未记录';
  const date = new Date(stamp);
  return Number.isNaN(date.valueOf()) ? stamp : date.toISOString().slice(11, 19) + ' UTC';
}

function peaks(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  return '左 ' + Number(pair[0]).toFixed(3) + ' / 右 ' + Number(pair[1]).toFixed(3);
}

export function heardLine(record, rate = 16000) {
  if (!record) return '没有已确认的试听';
  const values = peaks(record.peaks);
  const length = record.frames ? ' · ' + duration(record.frames, rate) : '';
  const name = record.name ? ' · ' + record.name : '';
  return clock(record.at) + (values ? ' · ' + values : '') + length + name;
}

export function resumeNotice(resume, rate = 16000) {
  if (!resume) return null;
  const frame = Number(resume.frame) || 0;
  const carried = resume.carry;
  const parts = [];
  if (frame > 0 || resume.position) parts.push('可继续试听 · ' + duration(frame, rate));
  if (carried) parts.push('接手位置 · ' + duration(Number(carried.frame) || 0, rate) +
    '（由 ' + carried.from + ' 交班）');
  if (resume.stoppedAt) parts.push('停声 ' + clock(resume.stoppedAt));
  const receipt = resume.last;
  if (receipt) {
    parts.push('原回执 ' + heardLine(receipt, rate));
  } else if (resume.auditions?.length) {
    parts.push('最近确认 ' + heardLine(resume.auditions[0], rate));
  }
  return parts.length ? parts.join('；') : null;
}

export function heardProof(record, rate = 16000) {
  if (!record) return '暂无';
  const values = peaks(record.peaks);
  const length = record.frames ? ' · ' + duration(record.frames, rate) : '';
  return (values ? values + length : '未测峰值') + ' · ' + clock(record.at);
}
