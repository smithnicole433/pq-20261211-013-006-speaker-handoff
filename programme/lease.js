import {check} from './contract.js';

const identifier = /^[A-Za-z0-9-]{8,80}$/u;
const modes = new Set(['playing', 'paused']);

export function token(value, field) {
  check(typeof value === 'string' && identifier.test(value), 'bad_input', field + '格式不正确');
  return value;
}

export function epoch(value) {
  check(Number.isSafeInteger(value) && value >= 0, 'bad_input', '设备轮次不正确');
  return value;
}

export function frame(value, max, field = '恢复位置') {
  check(Number.isSafeInteger(value) && value >= 0 && value <= max, 'bad_input', field + '不在可用范围');
  return value;
}

export function position(value, max) {
  if (value === undefined || value === null) return null;
  check(value && typeof value === 'object' && !Array.isArray(value), 'bad_input', '恢复位置不完整');
  check(typeof value.mode === 'string' && modes.has(value.mode), 'bad_input', '恢复位置状态不正确');
  return {mode: value.mode, frame: frame(value.frame, max)};
}
