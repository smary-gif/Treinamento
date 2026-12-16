import type {
  CronoRecord,
  MentorshipChatMsg,
  MentorshipComment,
  PatientCase,
  ReciclagemPersonProgress,
  SimulationCaseEval,
  TraineeProgressStore,
  TraineeStageKey,
  TrilhaStore,
} from '../types';
import { filterValidEvaluations, getCollaboratorOpMessages } from './evaluation';
import { isConversationClosed } from './helpers';

export function canonicalMapLookup<T>(
  map: Record<string, T> | undefined,
  personName: string,
  canonicalKeyFn: (s: string) => string
): T | undefined {
  if (!map || !personName) return undefined;
  if (Object.prototype.hasOwnProperty.call(map, personName) && map[personName] !== undefined) {
    return map[personName];
  }
  const targetKey = canonicalKeyFn(personName);
  if (!targetKey) return undefined;
  for (const [k, v] of Object.entries(map)) {
    if (v !== undefined && canonicalKeyFn(k) === targetKey) {
      return v;
    }
  }
  return undefined;
}

export function canonicalMapMergeAll<T>(
  map: Record<string, T> | undefined,
  personName: string,
  canonicalKeyFn: (s: string) => string,
  mergeFn: (acc: T | undefined, next: T) => T
): T | undefined {
  if (!map || !personName) return undefined;
  const targetKey = canonicalKeyFn(personName);
  let acc: T | undefined;
  for (const [k, v] of Object.entries(map)) {
    if (v === undefined) continue;
    if (k === personName || (targetKey && canonicalKeyFn(k) === targetKey)) {
      acc = mergeFn(acc, v);
    }
  }
  return acc;
}

export function mergeTrilhaStore(
  a?: TrilhaStore,
  b?: TrilhaStore,
  allItemIds?: string[]
): TrilhaStore {
  if (!a && !b) return { items: {}, quiz: {}, valid: {} };
  if (!a) return { ...b!, items: { ...(b!.items || {}) }, quiz: { ...(b!.quiz || {}) }, valid: { ...(b!.valid || {}) } };
  if (!b) return { ...a, items: { ...(a.items || {}) }, quiz: { ...(a.quiz || {}) }, valid: { ...(a.valid || {}) } };

  const aItemsTs = a.itemsUpdatedAt || 0;
  const bItemsTs = b.itemsUpdatedAt || 0;
  let mergedItems: Record<string, boolean>;
  if (aItemsTs > 0 && bItemsTs > 0 && bItemsTs !== aItemsTs) {
    mergedItems = bItemsTs > aItemsTs ? { ...(b.items || {}) } : { ...(a.items || {}) };
  } else {
    mergedItems = { ...(a.items || {}) };
    Object.entries(b.items || {}).forEach(([k, v]) => {
      if (v) mergedItems[k] = true;
    });
  }

  const mergedQuiz: Record<string, number> = { ...(a.quiz || {}) };
  Object.entries(b.quiz || {}).forEach(([stageId, score]) => {
    if (typeof score !== 'number' || Number.isNaN(score)) return;
    const prev = mergedQuiz[stageId];
    mergedQuiz[stageId] = typeof prev === 'number' ? Math.max(prev, score) : score;
  });

  const aValidTs = a.validUpdatedAt || 0;
  const bValidTs = b.validUpdatedAt || 0;
  let mergedValid: Record<string, { by: string; at: number }>;
  if (aValidTs > 0 && bValidTs > 0 && bValidTs !== aValidTs) {
    mergedValid = bValidTs > aValidTs ? { ...(b.valid || {}) } : { ...(a.valid || {}) };
  } else {
    mergedValid = { ...(a.valid || {}), ...(b.valid || {}) };
  }

  const mergedAnswers: Record<string, Record<number, number>> = {
    ...(a.lastQuizAnswers || {}),
    ...(b.lastQuizAnswers || {}),
  };

  const latestItemsTs = Math.max(aItemsTs, bItemsTs);
  const candidateCompletedAt =
    a.completedAt && b.completedAt
      ? Math.min(a.completedAt, b.completedAt)
      : a.completedAt || b.completedAt;

  let completedAt = candidateCompletedAt;
  let completedBy =
    (b.completedAt && (!a.completedAt || b.completedAt <= a.completedAt) ? b.completedBy : a.completedBy) ||
    b.completedBy ||
    a.completedBy;

  if (allItemIds && allItemIds.length > 0) {
    const isAllDone = allItemIds.every((id) => Boolean(mergedItems[id]));
    if (isAllDone) {
      completedAt = candidateCompletedAt || Math.max(a.updatedAt || 0, b.updatedAt || 0) || Date.now();
    } else if (latestItemsTs > (candidateCompletedAt || 0)) {
      completedAt = undefined;
      completedBy = undefined;
    }
  }

  const updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0, aItemsTs, bItemsTs, aValidTs, bValidTs);

  return {
    items: mergedItems,
    quiz: mergedQuiz,
    valid: mergedValid,
    ...(updatedAt > 0 ? { updatedAt } : {}),
    ...(latestItemsTs > 0 ? { itemsUpdatedAt: latestItemsTs } : {}),
    ...(Math.max(aValidTs, bValidTs) > 0 ? { validUpdatedAt: Math.max(aValidTs, bValidTs) } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(completedBy ? { completedBy } : {}),
    ...(Object.keys(mergedAnswers).length > 0 ? { lastQuizAnswers: mergedAnswers } : {}),
  };
}

export function mergeTraineeProgress(
  a?: TraineeProgressStore,
  b?: TraineeProgressStore
): TraineeProgressStore {
  const baseA = a || { prac: {}, best: {}, tries: {}, date: {}, simSignals: {}, aiCasesEvaluated: 0, aiCasesApproved: 0 };
  const baseB = b || { prac: {}, best: {}, tries: {}, date: {}, simSignals: {}, aiCasesEvaluated: 0, aiCasesApproved: 0 };

  const prac: Record<string, boolean> = { ...(baseA.prac || {}) };
  Object.entries(baseB.prac || {}).forEach(([k, v]) => {
    if (v) prac[k] = true;
  });

  const simSignals: Record<string, boolean> = { ...(baseA.simSignals || {}) };
  Object.entries(baseB.simSignals || {}).forEach(([k, v]) => {
    if (v) simSignals[k] = true;
  });

  const best: Partial<Record<TraineeStageKey, number>> = { ...(baseA.best || {}) };
  const tries: Partial<Record<TraineeStageKey, number>> = { ...(baseA.tries || {}) };
  const date: Partial<Record<TraineeStageKey, string>> = { ...(baseA.date || {}) };

  (['d1', 'd2', 'd3', 'final'] as TraineeStageKey[]).forEach((k) => {
    const ba = baseA.best?.[k];
    const bb = baseB.best?.[k];
    if (typeof ba === 'number' || typeof bb === 'number') {
      best[k] = Math.max(ba ?? 0, bb ?? 0);
    }
    const ta = baseA.tries?.[k] || 0;
    const tb = baseB.tries?.[k] || 0;
    if (ta > 0 || tb > 0) {
      tries[k] = Math.max(ta, tb);
    }
    if ((bb ?? -1) > (ba ?? -1) || tb > ta) {
      if (baseB.date?.[k]) date[k] = baseB.date[k];
    } else if (!date[k] && baseB.date?.[k]) {
      date[k] = baseB.date[k];
    }
  });

  const simResetAt = Math.max(baseA.simResetAt || 0, baseB.simResetAt || 0);

  return {
    prac,
    best,
    tries,
    date,
    simSignals,
    aiCasesEvaluated: Math.max(baseA.aiCasesEvaluated || 0, baseB.aiCasesEvaluated || 0),
    aiCasesApproved: Math.max(baseA.aiCasesApproved || 0, baseB.aiCasesApproved || 0),
    ...(simResetAt > 0 ? { simResetAt } : {}),
  };
}

export function mergeReciclagemProgress(
  a?: ReciclagemPersonProgress,
  b?: ReciclagemPersonProgress
): ReciclagemPersonProgress {
  if (!a && !b) {
    return {
      tenure: 'recente',
      subsetorPrincipal: 'Trainee',
      ciclo: 'Ciclo 2026.2',
      checklist: {},
      examTries: 0,
      calibracoes: [],
    };
  }
  if (!a) return b!;
  if (!b) return a;

  const checklist: Record<string, boolean> = { ...(a.checklist || {}) };
  Object.entries(b.checklist || {}).forEach(([k, v]) => {
    if (v) checklist[k] = true;
  });

  const calibById = new Map<string, ReciclagemPersonProgress['calibracoes'][number]>();
  (a.calibracoes || []).forEach((c) => {
    if (c?.id) calibById.set(c.id, c);
  });
  (b.calibracoes || []).forEach((c) => {
    if (c?.id) {
      const prev = calibById.get(c.id);
      calibById.set(c.id, prev ? { ...prev, ...c, resolvido: prev.resolvido || c.resolvido } : c);
    }
  });

  const examTries = Math.max(a.examTries || 0, b.examTries || 0);
  const examBest =
    typeof a.examBest === 'number' || typeof b.examBest === 'number'
      ? Math.max(a.examBest ?? 0, b.examBest ?? 0)
      : undefined;

  return {
    ...a,
    ...b,
    checklist,
    examTries,
    ...(examBest !== undefined ? { examBest } : {}),
    examDate: (b.examBest ?? -1) >= (a.examBest ?? -1) ? b.examDate || a.examDate : a.examDate || b.examDate,
    calibracoes: Array.from(calibById.values()),
    obsLideranca: (b.obsLideranca || '').length >= (a.obsLideranca || '').length ? b.obsLideranca : a.obsLideranca,
  };
}

export function hasCaseProgress(p: PatientCase): boolean {
  if (!p) return false;
  if (getCollaboratorOpMessages(p.msgs || []).length > 0) return true;
  if ((p.notas || []).length > 0) return true;
  if (p.manualScheduled) return true;
  if (p.atend === 'Resolvido' || p.atend === 'Fechado') return true;
  if (p.sol && ((p.sol.h || []).length > 1 || p.sol.st !== 'pendente')) return true;
  if ((p.msgs || []).some((m) => !m.seeded && (m.from === 'evt' || m.from === 'op'))) return true;
  return false;
}

export function getCaseLastActivityTs(p: PatientCase): number {
  let maxTs = typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) ? p.updatedAt : 0;
  for (const m of p.msgs || []) {
    if (typeof m.ts === 'number' && Number.isFinite(m.ts) && m.ts > maxTs) {
      maxTs = m.ts;
    }
  }
  return maxTs;
}

function hydratePreservedCaseDetails(chosen: PatientCase, other: PatientCase): PatientCase {
  const chosenHasHist =
    Boolean(chosen.hist?.consultas?.length) || Boolean(chosen.hist?.entregas?.length);
  const otherHasHist =
    Boolean(other.hist?.consultas?.length) || Boolean(other.hist?.entregas?.length);

  const chosenHasFullSc = Boolean(chosen.sc?.desc && chosen.sc.desc.length > 20);
  const otherHasFullSc = Boolean(other.sc?.desc && other.sc.desc.length > 20);

  const chosenHasAudio = chosen.notas?.some((n) => typeof n.audio === 'string' && n.audio.length > 0);
  const otherAudioById = new Map(
    (other.notas || [])
      .filter((n) => typeof n.audio === 'string' && n.audio.length > 0)
      .map((n) => [n.id, n.audio])
  );

  const mergedNotas =
    !chosenHasAudio && otherAudioById.size > 0
      ? (chosen.notas || []).map((n) => ({
          ...n,
          audio: n.audio || otherAudioById.get(n.id) || null,
        }))
      : chosen.notas;

  return {
    ...chosen,
    hist: chosenHasHist || !otherHasHist ? chosen.hist : other.hist,
    sc: chosenHasFullSc || !otherHasFullSc ? chosen.sc : other.sc,
    notas: mergedNotas,
    typing: false,
  };
}

export function pickBetterPatientCase(a: PatientCase, b: PatientCase): PatientCase {
  const aOps = getCollaboratorOpMessages(a.msgs || []).length;
  const bOps = getCollaboratorOpMessages(b.msgs || []).length;
  if (bOps !== aOps) {
    return bOps > aOps ? hydratePreservedCaseDetails(b, a) : hydratePreservedCaseDetails(a, b);
  }
  const aMsgs = (a.msgs || []).length;
  const bMsgs = (b.msgs || []).length;
  if (bMsgs !== aMsgs) {
    return bMsgs > aMsgs ? hydratePreservedCaseDetails(b, a) : hydratePreservedCaseDetails(a, b);
  }
  const aNotas = (a.notas || []).length;
  const bNotas = (b.notas || []).length;
  if (bNotas !== aNotas) {
    return bNotas > aNotas ? hydratePreservedCaseDetails(b, a) : hydratePreservedCaseDetails(a, b);
  }
  const aClosed = isConversationClosed(a.atend) ? 1 : 0;
  const bClosed = isConversationClosed(b.atend) ? 1 : 0;
  if (bClosed !== aClosed) {
    return bClosed > aClosed ? hydratePreservedCaseDetails(b, a) : hydratePreservedCaseDetails(a, b);
  }
  const aSched = a.manualScheduled ? 1 : 0;
  const bSched = b.manualScheduled ? 1 : 0;
  if (bSched !== aSched) {
    return bSched > aSched ? hydratePreservedCaseDetails(b, a) : hydratePreservedCaseDetails(a, b);
  }
  const aTs = getCaseLastActivityTs(a);
  const bTs = getCaseLastActivityTs(b);
  if (bTs !== aTs) {
    return bTs > aTs ? hydratePreservedCaseDetails(b, a) : hydratePreservedCaseDetails(a, b);
  }
  return hydratePreservedCaseDetails(b, a);
}

export function mergePatientCaseLists(
  localList: PatientCase[] = [],
  remoteList: PatientCase[] = [],
  resetAt = 0
): PatientCase[] {
  const isAfterReset = (c: PatientCase) => {
    if (!resetAt || resetAt <= 0) return true;
    const ts = getCaseLastActivityTs(c);
    return ts > 0 && ts >= resetAt;
  };

  const byId = new Map<string, PatientCase>();
  localList.forEach((c) => {
    if (!c?.id || !isAfterReset(c)) return;
    byId.set(c.id, c.typing ? { ...c, typing: false } : c);
  });
  remoteList.forEach((c) => {
    if (!c?.id || !isAfterReset(c)) return;
    const clean = c.typing ? { ...c, typing: false } : c;
    const existing = byId.get(c.id);
    byId.set(c.id, existing ? pickBetterPatientCase(existing, clean) : clean);
  });
  return Array.from(byId.values());
}

export function mergeSimEvaluations(
  a: SimulationCaseEval[] = [],
  b: SimulationCaseEval[] = []
): SimulationCaseEval[] {
  const cleanA = filterValidEvaluations(a);
  const cleanB = filterValidEvaluations(b);
  const byId = new Map<string, SimulationCaseEval>();
  cleanA.forEach((ev) => {
    if (ev?.id) byId.set(ev.id, ev);
  });
  cleanB.forEach((ev) => {
    if (ev?.id) byId.set(ev.id, ev);
  });
  return Array.from(byId.values())
    .sort((x, y) => (x.evaluatedAt || 0) - (y.evaluatedAt || 0))
    .slice(-80);
}

export function mergeCronoRecords(a?: CronoRecord | null, b?: CronoRecord | null): CronoRecord | null {
  if (!a && !b) return null;
  if (!a) return b || null;
  if (!b) return a;
  const aAt = a.at || 0;
  const bAt = b.at || 0;
  const newer = bAt >= aAt ? b : a;
  const older = bAt >= aAt ? a : b;
  const subs: CronoRecord['subs'] = { ...(older.subs || {}) };
  Object.entries(newer.subs || {}).forEach(([subName, val]) => {
    const prev = subs[subName] || {};
    subs[subName] = {
      ...prev,
      ...val,
      teoria: val.teoria ?? prev.teoria,
      pratica: val.pratica ?? prev.pratica,
    };
  });
  return {
    ...older,
    ...newer,
    subs,
  };
}

export function mergeMentorshipComments(
  a: MentorshipComment[] = [],
  b: MentorshipComment[] = []
): MentorshipComment[] {
  const byId = new Map<string, MentorshipComment>();
  [...a, ...b].forEach((c) => {
    if (c?.id) byId.set(c.id, c);
  });
  return Array.from(byId.values())
    .sort((x, y) => (y.ts || 0) - (x.ts || 0))
    .slice(0, 150);
}

export function mergeMentorshipChats(
  a: MentorshipChatMsg[] = [],
  b: MentorshipChatMsg[] = []
): MentorshipChatMsg[] {
  const byId = new Map<string, MentorshipChatMsg>();
  [...a, ...b].forEach((m) => {
    if (m?.id) byId.set(m.id, m);
  });
  return Array.from(byId.values())
    .sort((x, y) => (x.ts || 0) - (y.ts || 0))
    .slice(-300);
}

export function buildPatientSaveSignature(
  patients: PatientCase[],
  testerName: string
): { activeCases: PatientCase[]; sig: string } {
  const activeCases = patients.filter(hasCaseProgress);
  const sig = `${testerName}::${activeCases
    .map((p) => {
      const lastMsg = p.msgs[p.msgs.length - 1];
      const lastMsgKey = lastMsg
        ? `${lastMsg.id}:${lastMsg.text.length}:${lastMsg.aiAnswered ? 1 : 0}:${lastMsg.aiClosing ? 1 : 0}`
        : '';
      return `${p.id}:${p.msgs.length}:${lastMsgKey}:${p.notas.length}:${p.atend}:${p.status}:${p.crm || ''}:${p.pipeline || ''}:${p.dept}:${p.data}:${p.hora}:${p.medico}:${p.manualScheduled ? 1 : 0}:${p.paymentStatus || ''}:${p.sol?.st || ''}:${p.sol?.h?.length || 0}:${p.ev}`;
    })
    .join('|')}`;
  return { activeCases, sig };
}
