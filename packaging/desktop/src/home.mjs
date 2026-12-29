import { catalog } from './workspace.mjs';

export const files = Object.freeze(
  ['lab', 'pdf', 'slides', 'doc']
    .map((id) => catalog.find((file) => file.id === id))
    .filter((file) => file !== undefined),
);

const EMPTY_MODES = new Set(['empty', 'loading']);
const DEGRADED_MODES = new Set(['offline', 'unpaired', 'paused', 'signin', 'failed']);
const MODES = new Set(['ready', ...EMPTY_MODES, ...DEGRADED_MODES]);
const FILE_INDEX = new Map(files.map((file, index) => [file.id, index]));

function canSelect(mode) {
  return mode === 'ready' || DEGRADED_MODES.has(mode);
}

function nextState(state, patch) {
  return Object.freeze({ ...state, ...patch });
}

export function initial(mode = 'ready') {
  const normalized = typeof mode === 'string' && MODES.has(mode) ? mode : 'ready';
  return Object.freeze({
    mode: normalized,
    selected: EMPTY_MODES.has(normalized) ? null : 'pdf',
    synced: false,
  });
}

export function reduce(state, action) {
  if (!state || typeof state !== 'object' || !action || typeof action !== 'object') {
    return state;
  }

  switch (action.type) {
    case 'select': {
      if (!canSelect(state.mode) || typeof action.id !== 'string' || !FILE_INDEX.has(action.id)) {
        return state;
      }
      return action.id === state.selected ? state : nextState(state, { selected: action.id });
    }

    case 'move': {
      if (!canSelect(state.mode) || (action.delta !== 1 && action.delta !== -1)) {
        return state;
      }
      let nextIndex;
      if (state.selected === null) {
        nextIndex = action.delta === 1 ? 0 : files.length - 1;
      } else {
        if (typeof state.selected !== 'string' || !FILE_INDEX.has(state.selected)) {
          return state;
        }
        const index = FILE_INDEX.get(state.selected);
        nextIndex = Math.max(0, Math.min(files.length - 1, index + action.delta));
      }
      const nextId = files[nextIndex].id;
      return nextId === state.selected ? state : nextState(state, { selected: nextId });
    }

    case 'dismiss':
      return state.selected === null ? state : nextState(state, { selected: null });

    case 'sync':
      return state.mode === 'ready' && state.synced !== true
        ? nextState(state, { synced: true })
        : state;

    case 'recover':
      return DEGRADED_MODES.has(state.mode) ? nextState(state, { mode: 'ready' }) : state;

    default:
      return state;
  }
}
