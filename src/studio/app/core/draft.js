// 设计工作台：本地工作草稿、50 步不可变撤销栈与三元基准锁（纯函数，零 DOM 依赖）。
import {emptyDesignPayload, normalizeDesignPayload} from '../../../contracts/design-payload.mjs';
import {payloadHashData} from '../../../domain/design.mjs';

export const MAX_UNDO = 50;

const BASE_HASH_FIELDS = ['datasetHash', 'modelHash', 'payloadHash'];

function normalizeBaseHash(baseHash = {}) {
  return {
    datasetHash: baseHash?.datasetHash ?? null,
    modelHash: baseHash?.modelHash ?? null,
    payloadHash: baseHash?.payloadHash ?? null
  };
}

function normalizeInitial(initialPayload) {
  return initialPayload === null || initialPayload === undefined
    ? emptyDesignPayload()
    : normalizeDesignPayload(initialPayload);
}

export function createDraft({
  scheme = null,
  parentSeq = null,
  datasetId = null,
  baseHash = {},
  initialPayload = null
} = {}) {
  const initial = normalizeInitial(initialPayload);
  return {
    scheme,
    parentSeq,
    datasetId,
    baseHash: normalizeBaseHash(baseHash),
    initialPayload: structuredClone(initial),
    payload: structuredClone(initial),
    undoStack: [],
    redoStack: []
  };
}

export function applyDraftChange(draft, mutatorOrPayload) {
  if (!draft) return null;
  const rawNext = typeof mutatorOrPayload === 'function'
    ? (() => {
      const cloned = structuredClone(draft.payload);
      const returned = mutatorOrPayload(cloned);
      return returned === undefined ? cloned : returned;
    })()
    : mutatorOrPayload;

  const nextPayload = normalizeDesignPayload(rawNext);
  if (payloadHashData(nextPayload) === payloadHashData(draft.payload)) {
    return draft;
  }

  const nextUndo = [...draft.undoStack, structuredClone(draft.payload)];
  const trimmedUndo = nextUndo.length > MAX_UNDO
    ? nextUndo.slice(nextUndo.length - MAX_UNDO)
    : nextUndo;

  return {
    ...draft,
    payload: nextPayload,
    undoStack: trimmedUndo,
    redoStack: []
  };
}

export function undoDraft(draft) {
  if (!draft || !Array.isArray(draft.undoStack) || draft.undoStack.length === 0) {
    return draft;
  }
  const previous = draft.undoStack[draft.undoStack.length - 1];
  const nextRedo = [...draft.redoStack, structuredClone(draft.payload)];
  const trimmedRedo = nextRedo.length > MAX_UNDO
    ? nextRedo.slice(nextRedo.length - MAX_UNDO)
    : nextRedo;

  return {
    ...draft,
    payload: structuredClone(previous),
    undoStack: draft.undoStack.slice(0, -1),
    redoStack: trimmedRedo
  };
}

export function redoDraft(draft) {
  if (!draft || !Array.isArray(draft.redoStack) || draft.redoStack.length === 0) {
    return draft;
  }
  const next = draft.redoStack[draft.redoStack.length - 1];
  const nextUndo = [...draft.undoStack, structuredClone(draft.payload)];
  const trimmedUndo = nextUndo.length > MAX_UNDO
    ? nextUndo.slice(nextUndo.length - MAX_UNDO)
    : nextUndo;

  return {
    ...draft,
    payload: structuredClone(next),
    undoStack: trimmedUndo,
    redoStack: draft.redoStack.slice(0, -1)
  };
}

export function isDraftDirty(draft, savedPayload) {
  if (!draft) return false;
  const baseline = savedPayload === undefined ? draft.initialPayload : savedPayload;
  return payloadHashData(draft.payload) !== payloadHashData(baseline);
}

export function checkDraftConflict(draft, latestRemoteBaseHash) {
  if (!draft || !latestRemoteBaseHash || typeof latestRemoteBaseHash !== 'object') {
    return {conflict: false, changedFields: []};
  }
  const changedFields = [];
  for (const field of BASE_HASH_FIELDS) {
    const localVal = draft.baseHash?.[field] ?? null;
    const remoteVal = latestRemoteBaseHash?.[field] ?? null;
    if (localVal !== null && remoteVal !== null && localVal !== remoteVal) {
      changedFields.push(field);
    }
  }
  return {conflict: changedFields.length > 0, changedFields};
}

export function canUndoDraft(draft) {
  return Boolean(draft && Array.isArray(draft.undoStack) && draft.undoStack.length > 0);
}

export function canRedoDraft(draft) {
  return Boolean(draft && Array.isArray(draft.redoStack) && draft.redoStack.length > 0);
}
