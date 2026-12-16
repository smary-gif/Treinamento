import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BarChart3,
  Bot,
  CalendarCheck,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import {
  canonicalPersonKey,
  computeReciclagemStatus,
  computeTraineeSummary,
  EMPTY_RECICLAGEM_PROGRESS,
  EMPTY_TRAINEE_PROGRESS,
  EQUIPE,
  RECICLAGEM_MIN,
  TRAIN_DEPTS,
  TRILHA_STAGES,
  TRN_MAXT,
  TRN_MIN,
} from '../data/defaults';
import type {
  AppView,
  CronoRecord,
  PatientCase,
  ReciclagemPersonProgress,
  RoteiroRule,
  SimulationCaseEval,
  TraineeProgressStore,
  TraineeStageKey,
  TrilhaStore,
} from '../types';
import {
  computeSimPerformanceStats,
  evaluateSimulationCase,
  evaluateSimulationCaseWithAI,
  filterValidEvaluations,
  formatResponseTime,
  getCollaboratorOpMessages,
} from '../utils/evaluation';
import { initials, isConversationClosed, norm } from '../utils/helpers';
import {
  canonicalMapMergeAll,
  mergeCronoRecords,
  mergePatientCaseLists,
  mergeReciclagemProgress,
  mergeSimEvaluations,
  mergeTraineeProgress,
  mergeTrilhaStore,
} from '../utils/persistenceMerge';
import { StatusBadge } from './StatusBadge';

const ALL_TRILHA_ITEM_IDS = TRILHA_STAGES.flatMap((s) => s.items.map(([id]) => id));

interface AdminMonitorModalProps {
  open: boolean;
  onClose: () => void;
  activeAdminLabel: string | null;
  collaborators: string[];
  adminTesterNames?: string[];
  activeCollaborator: string;
  onSelectCollaborator: (name: string) => void;
  traineeByPerson: Record<string, TraineeProgressStore>;
  reciclagemByPerson: Record<string, ReciclagemPersonProgress>;
  trilhaData: Record<string, TrilhaStore>;
  cronoRecords: Record<string, CronoRecord>;
  teamSubsectors: Record<string, string>;
  opsAccessOverrides: Record<string, 'unlocked' | 'locked'>;
  onToggleOpsAccess: (personName: string, nextUnlocked: boolean) => void;
  reciclagemAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  onToggleReciclagemAccess?: (personName: string, nextUnlocked: boolean) => void;
  simEvaluationsByPerson?: Record<string, SimulationCaseEval[]>;
  simRespondedCasesByPerson?: Record<string, PatientCase[]>;
  activeSimTesterName?: string;
  patients?: PatientCase[];
  aiConfigured?: boolean;
  customRules?: RoteiroRule[];
  onEvaluateSimulation?: (evalResult: SimulationCaseEval) => void;
  onResetSim?: (personName?: string) => void;
  onClearSimEvaluations?: (personName: string) => void;
  onAddCollaborator?: (name: string, subsector?: string) => void;
  onRemoveCollaborator?: (name: string) => void;
  onRefreshSync: () => Promise<void>;
  onGoView: (view: AppView) => void;
}

const STAGE_META: Array<{ key: TraineeStageKey; label: string; min: number; maxTries: number }> = [
  { key: 'd1', label: 'Dia 1 · Básico', min: TRN_MIN.d1, maxTries: TRN_MAXT.d1 },
  { key: 'd2', label: 'Dia 2 · Intermediário', min: TRN_MIN.d2, maxTries: TRN_MAXT.d2 },
  { key: 'd3', label: 'Dia 3 · Avançado', min: TRN_MIN.d3, maxTries: TRN_MAXT.d3 },
  { key: 'final', label: 'Prova Final Hard', min: TRN_MIN.final, maxTries: TRN_MAXT.final },
];

const RUBRIC_GUIDE = [
  { name: 'Respondeu o que foi perguntado', max: 35, desc: 'Avalia o contexto turno a turno para confirmar se todas as perguntas e regras do paciente ou médico foram respondidas.' },
  { name: 'Caso do paciente solucionado', max: 30, desc: 'Verifica se o atendimento foi realmente resolvido no chat/CRM e concluído corretamente sem pendências abertas.' },
  { name: 'Tempo de resposta', max: 20, desc: 'Mede a velocidade média de resposta ao contato (≤ 25s = 20 pts; ≤ 45s = 18 pts; ≤ 90s = 15 pts) e o tempo até concluir.' },
  { name: 'Acolhimento e clareza sem jargão', max: 15, desc: 'Saudação cordial, explicação objetiva e zero exposição de termos internos (pipeline, nota interna, /atalho).' },
];

export function AdminMonitorModal({
  open,
  onClose,
  activeAdminLabel,
  collaborators,
  adminTesterNames = [],
  activeCollaborator,
  onSelectCollaborator,
  traineeByPerson,
  reciclagemByPerson,
  trilhaData,
  cronoRecords,
  teamSubsectors,
  opsAccessOverrides,
  onToggleOpsAccess,
  reciclagemAccessOverrides = {},
  onToggleReciclagemAccess,
  simEvaluationsByPerson = {},
  simRespondedCasesByPerson = {},
  activeSimTesterName = '',
  patients = [],
  aiConfigured = false,
  customRules = [],
  onEvaluateSimulation,
  onResetSim,
  onClearSimEvaluations,
  onAddCollaborator,
  onRemoveCollaborator,
  onRefreshSync,
  onGoView,
}: AdminMonitorModalProps) {
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [gradingBusy, setGradingBusy] = useState(false);
  const [inspectedName, setInspectedName] = useState<string>(activeCollaborator);
  const [gradeDeptFilter, setGradeDeptFilter] = useState<string>('Todos');
  const [gradePatientId, setGradePatientId] = useState<string>('');
  const [showRubricGuide, setShowRubricGuide] = useState<boolean>(false);
  const [confirmClearPerson, setConfirmClearPerson] = useState<string | null>(null);
  const [showAddCollab, setShowAddCollab] = useState(false);
  const [newCollabName, setNewCollabName] = useState('');
  const [newCollabSubsector, setNewCollabSubsector] = useState('Trainee');
  const [confirmRemovePerson, setConfirmRemovePerson] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setInspectedName((prev) => prev || activeCollaborator);
      setConfirmClearPerson(null);
      setConfirmRemovePerson(null);
    }
  }, [open, activeCollaborator]);

  const allSelectablePreview = [...collaborators, ...adminTesterNames];
  const inspectedPerson = allSelectablePreview.includes(inspectedName)
    ? inspectedName
    : collaborators[0] || activeCollaborator;

  const allRespondedPatients = useMemo(() => {
    const savedForPerson =
      canonicalMapMergeAll(
        simRespondedCasesByPerson,
        inspectedPerson,
        canonicalPersonKey,
        (acc, cur) => mergePatientCaseLists(acc || [], cur)
      ) || [];
    const byId = new Map<string, PatientCase>();
    savedForPerson.forEach((p) => {
      if (p?.id && getCollaboratorOpMessages(p.msgs).length > 0) {
        byId.set(p.id, p);
      }
    });
    if (canonicalPersonKey(inspectedPerson) === canonicalPersonKey(activeSimTesterName)) {
      patients.forEach((p) => {
        const liveOps = getCollaboratorOpMessages(p.msgs).length;
        if (liveOps <= 0) return;
        const existing = byId.get(p.id);
        const existingOps = existing ? getCollaboratorOpMessages(existing.msgs).length : 0;
        if (!existing || liveOps >= existingOps) {
          byId.set(p.id, p);
        }
      });
    }
    return Array.from(byId.values());
  }, [simRespondedCasesByPerson, inspectedPerson, activeSimTesterName, patients]);

  const respondedSimulatorCases = useMemo(() => {
    const filtered =
      gradeDeptFilter === 'Todos'
        ? allRespondedPatients
        : allRespondedPatients.filter((p) => p.key === gradeDeptFilter);
    return [...filtered].sort((a, b) => {
      const aClosed = isConversationClosed(a.atend) ? 1 : 0;
      const bClosed = isConversationClosed(b.atend) ? 1 : 0;
      if (bClosed !== aClosed) return bClosed - aClosed;
      return (
        getCollaboratorOpMessages(b.msgs).length -
        getCollaboratorOpMessages(a.msgs).length
      );
    });
  }, [allRespondedPatients, gradeDeptFilter]);

  const respondedCasesCount = respondedSimulatorCases.length;

  useEffect(() => {
    if (!respondedSimulatorCases.length) {
      if (gradePatientId !== '') setGradePatientId('');
      return;
    }
    if (!respondedSimulatorCases.some((p) => p.id === gradePatientId)) {
      setGradePatientId(respondedSimulatorCases[0].id);
    }
  }, [respondedSimulatorCases, gradePatientId]);

  const getSubsector = (name: string) => {
    if (adminTesterNames.includes(name)) return 'Administração';
    const key = canonicalPersonKey(name);
    if (teamSubsectors[key]) return teamSubsectors[key];
    if (teamSubsectors[name]) return teamSubsectors[name];
    const m = EQUIPE.find((item) => canonicalPersonKey(item.nome) === key);
    return m?.subsetor || 'Trainee';
  };

  const getPersonTrainee = (personName: string) =>
    canonicalMapMergeAll(traineeByPerson, personName, canonicalPersonKey, (acc, cur) =>
      mergeTraineeProgress(acc, cur)
    ) || EMPTY_TRAINEE_PROGRESS();

  const getPersonTrilha = (personName: string) =>
    canonicalMapMergeAll(trilhaData, personName, canonicalPersonKey, (acc, cur) =>
      mergeTrilhaStore(acc, cur, ALL_TRILHA_ITEM_IDS)
    );

  const getPersonRec = (personName: string) =>
    canonicalMapMergeAll(reciclagemByPerson, personName, canonicalPersonKey, (acc, cur) =>
      mergeReciclagemProgress(acc, cur)
    ) || EMPTY_RECICLAGEM_PROGRESS(personName);

  const getPersonSimEvals = (personName: string) =>
    canonicalMapMergeAll(simEvaluationsByPerson, personName, canonicalPersonKey, (acc, cur) =>
      mergeSimEvaluations(acc || [], cur)
    ) || [];

  const getTraineeLockStatus = (personName: string) => {
    const key = canonicalPersonKey(personName);
    const manual = opsAccessOverrides[key];
    const p = getPersonTrainee(personName);
    const s = computeTraineeSummary(p, getPersonTrilha(personName));
    const rec = computeReciclagemStatus(getPersonRec(personName));
    if (manual === 'locked') return { unlocked: false, reason: 'Bloqueio manual ADM' };
    if (manual === 'unlocked') return { unlocked: true, reason: 'Liberado pela ADM' };
    if (s.trilhaPct >= 100) return { unlocked: true, reason: 'Trilha concluída' };
    if (rec.examPassed || rec.status === 'Aprovada') {
      return { unlocked: true, reason: 'Reciclagem aprovada' };
    }
    if (s.completedStages === 4) return { unlocked: true, reason: 'Provas concluídas' };
    return { unlocked: false, reason: 'Aguardando trilha ou reciclagem' };
  };

  const isReciclagemUnlockedFor = (personName: string) =>
    reciclagemAccessOverrides[canonicalPersonKey(personName)] === 'unlocked';

  const filteredList = useMemo(() => {
    const q = norm(search.trim());
    if (!q) return collaborators;
    return collaborators.filter((name) => {
      const sub = getSubsector(name);
      return norm(name).includes(q) || norm(sub).includes(q);
    });
  }, [collaborators, search, teamSubsectors, adminTesterNames]);

  const filteredAdmins = useMemo(() => {
    const q = norm(search.trim());
    if (!q) return adminTesterNames;
    return adminTesterNames.filter(
      (name) => norm(name).includes(q) || norm('administracao').includes(q)
    );
  }, [adminTesterNames, search]);

  if (!open) return null;

  const allSelectable = [...collaborators, ...adminTesterNames];
  const selectedName = allSelectable.includes(inspectedName)
    ? inspectedName
    : collaborators[0] || activeCollaborator;
  const isSelectedAdmin = adminTesterNames.includes(selectedName);

  const selectedProgress = getPersonTrainee(selectedName);
  const selectedTrilha = getPersonTrilha(selectedName);
  const selectedSummary = computeTraineeSummary(selectedProgress, selectedTrilha);
  const selectedRecRaw = getPersonRec(selectedName);
  const selectedRec = computeReciclagemStatus(selectedRecRaw);
  const selectedCrono = canonicalMapMergeAll(
    cronoRecords,
    selectedName,
    canonicalPersonKey,
    (acc, cur) => mergeCronoRecords(acc, cur) || cur
  );
  const selectedLock = getTraineeLockStatus(selectedName);
  const selectedRecUnlocked = isReciclagemUnlockedFor(selectedName);
  const selectedSub = getSubsector(selectedName);
  const selectedSimEvals = getPersonSimEvals(selectedName);
  const selectedSimStats = computeSimPerformanceStats(selectedSimEvals);

  const cronoEntries = selectedCrono ? Object.entries(selectedCrono.subs || {}) : [];
  const dominaCount = cronoEntries.filter(([, v]) => v.nivel === 'Domina').length;

  const getAllGrades = (name: string) => {
    const p = getPersonTrainee(name);
    const rec = getPersonRec(name);
    const tr = getPersonTrilha(name);
    const vals: number[] = [];
    (['d1', 'd2', 'd3', 'final'] as TraineeStageKey[]).forEach((k) => {
      const s = p.best[k];
      if (typeof s === 'number') vals.push(s);
    });
    if (typeof rec?.examBest === 'number') vals.push(rec.examBest);
    Object.values(tr?.quiz || {}).forEach((q) => {
      if (typeof q === 'number') vals.push(q);
    });
    const simList = getPersonSimEvals(name);
    simList.slice(-5).forEach((ev) => vals.push(ev.score));
    const avg = vals.length
      ? Math.round(vals.reduce((acc, n) => acc + n, 0) / vals.length)
      : null;
    return { vals, avg };
  };

  const selectedGrades = getAllGrades(selectedName);
  const trilhaQuizzes = Object.entries(selectedTrilha?.quiz || {});
  const cronoObsList = cronoEntries
    .filter(([, v]) => v.obs && v.obs.trim())
    .map(([subName, v]) => ({ subName, obs: v.obs!.trim() }));

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshSync();
    } finally {
      setRefreshing(false);
    }
  };

  const handleGradeSelectedNow = async () => {
    if (!onEvaluateSimulation || !gradePatientId || gradingBusy) return;
    const p = respondedSimulatorCases.find((item) => item.id === gradePatientId);
    if (!p) return;
    setGradingBusy(true);
    try {
      const evalRes = aiConfigured
        ? await evaluateSimulationCaseWithAI(p, activeAdminLabel || 'ADM', selectedName, customRules)
        : evaluateSimulationCase(p, activeAdminLabel || 'ADM', selectedName);
      onEvaluateSimulation(evalRes);
    } finally {
      setGradingBusy(false);
    }
  };

  const handleGradeAllResponded = async () => {
    if (!onEvaluateSimulation || !respondedSimulatorCases.length || gradingBusy) return;
    setGradingBusy(true);
    try {
      for (const p of respondedSimulatorCases) {
        const evalRes = aiConfigured
          ? await evaluateSimulationCaseWithAI(p, activeAdminLabel || 'ADM', selectedName, customRules)
          : evaluateSimulationCase(p, activeAdminLabel || 'ADM', selectedName);
        onEvaluateSimulation(evalRes);
      }
    } finally {
      setGradingBusy(false);
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-[72] bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 md:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="adm-monitor-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[1060px] max-h-[calc(100vh-32px)] rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3 bg-[var(--surface)]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] grid place-items-center shrink-0">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent)] block">
                Administração · {activeAdminLabel || 'Liderança'}
              </span>
              <h2 id="adm-monitor-title" className="text-lg font-bold text-[var(--ink)] truncate">
                Escolha a colaboradora para acompanhar e ver notas
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)] disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent)] ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Atualizando...' : 'Atualizar notas'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar painel da ADM"
              className="h-8 w-8 rounded-lg border border-[var(--line)] grid place-items-center text-[var(--muted)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Two-column body */}
        <div className="grid grid-cols-1 md:grid-cols-[310px_minmax(0,1fr)] flex-1 min-h-0 overflow-hidden">
          {/* Left: Girl Picker */}
          <div className="border-b md:border-b-0 md:border-r border-[var(--line)] flex flex-col min-h-[220px] max-h-[320px] md:max-h-none bg-[var(--surface-2)]/60">
            <div className="p-3 border-b border-[var(--line)] space-y-2">
              <div className="flex items-center gap-1.5">
                <label className="relative block flex-1">
                  <Search className="h-3.5 w-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar colaboradora..."
                    aria-label="Buscar colaboradora para acompanhar"
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] pl-8 pr-3 py-1.5 text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </label>
                {onAddCollaborator && (
                  <button
                    type="button"
                    onClick={() => setShowAddCollab((v) => !v)}
                    title="Incluir nova colaboradora"
                    className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold whitespace-nowrap ${
                      showAddCollab
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Incluir
                  </button>
                )}
              </div>

              {onAddCollaborator && showAddCollab && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = newCollabName.trim();
                    if (!clean) return;
                    onAddCollaborator(clean, newCollabSubsector);
                    setInspectedName(clean);
                    setNewCollabName('');
                    setShowAddCollab(false);
                  }}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2 space-y-1.5 text-xs"
                >
                  <input
                    type="text"
                    value={newCollabName}
                    onChange={(e) => setNewCollabName(e.target.value)}
                    placeholder="Nome da nova menina..."
                    aria-label="Nome da nova colaboradora"
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <div className="flex items-center gap-1.5">
                    <select
                      value={newCollabSubsector}
                      onChange={(e) => setNewCollabSubsector(e.target.value)}
                      aria-label="Subsetor inicial"
                      className="flex-1 min-w-0 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2 py-1 text-[11px] text-[var(--ink)]"
                    >
                      {[
                        'Trainee',
                        'Auditoria',
                        'Chat geral',
                        'Agendamento e reagendamento',
                        'Confirmação',
                        'Suporte aos pacientes',
                        'Suporte aos médicos',
                        'Solicitações',
                      ].map((subOpt) => (
                        <option key={subOpt} value={subOpt}>
                          {subOpt}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap hover:brightness-105"
                    >
                      Adicionar
                    </button>
                  </div>
                </form>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredList.map((name) => {
                const p = getPersonTrainee(name);
                const s = computeTraineeSummary(p, getPersonTrilha(name));
                const recRaw = getPersonRec(name);
                const sub = getSubsector(name);
                const isSel = name === selectedName;
                const lockInfo = getTraineeLockStatus(name);
                const recUnlocked = isReciclagemUnlockedFor(name);
                const { avg } = getAllGrades(name);
                const simStats = computeSimPerformanceStats(getPersonSimEvals(name));

                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => {
                      setInspectedName(name);
                      onSelectCollaborator(name);
                      void onRefreshSync();
                    }}
                    className={`w-full text-left rounded-xl border px-3 py-2.5 transition-colors flex items-start justify-between gap-2 ${
                      isSel
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-transparent hover:border-[var(--line)] hover:bg-[var(--surface)]'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="h-8 w-8 rounded-full bg-[var(--surface)] border border-[var(--line)] text-[var(--accent)] font-bold text-[11px] grid place-items-center shrink-0">
                        {initials(name)}
                      </span>
                      <div className="min-w-0">
                        <strong className="text-xs text-[var(--ink)] block truncate">{name}</strong>
                        <span className="text-[11px] text-[var(--muted)] block truncate">
                          {sub}
                        </span>
                        <span className="text-[10px] font-mono-num text-[var(--muted)] block mt-0.5">
                          {simStats.avgScoreLast5 !== null
                            ? `Sim. 5c: ${simStats.avgScoreLast5}% · `
                            : avg !== null
                              ? `Média ${avg}% · `
                              : 'Sem notas · '}
                          Provas {s.completedStages}/4 · Trilha {s.trilhaPct}%
                          {recRaw.examBest !== undefined ? ` · Rec. ${recRaw.examBest}%` : ''}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 mt-0.5 shrink-0">
                      <span
                        title={`Trainee: ${lockInfo.reason}`}
                        className={
                          lockInfo.unlocked
                            ? 'text-[var(--accent)]'
                            : 'text-amber-600 dark:text-amber-300'
                        }
                      >
                        {lockInfo.unlocked ? (
                          <Unlock className="h-3.5 w-3.5" />
                        ) : (
                          <Lock className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <span
                        title={
                          recUnlocked
                            ? 'Reciclagem liberada pela ADM'
                            : 'Reciclagem bloqueada com cadeado'
                        }
                        className={`text-[9px] font-bold px-1 py-0.5 rounded border ${
                          recUnlocked
                            ? 'border-[var(--accent)]/40 text-[var(--accent)] bg-[var(--accent-soft)]/50'
                            : 'border-amber-500/35 text-amber-600 dark:text-amber-300'
                        }`}
                      >
                        R
                      </span>
                    </div>
                  </button>
                );
              })}

              {filteredAdmins.length > 0 && (
                <div className="pt-2 mt-2 border-t border-[var(--line)] space-y-1">
                  <span className="px-2 text-[10px] font-bold uppercase tracking-wider text-[var(--muted)] block">
                    Testes da Administração (ADM)
                  </span>
                  {filteredAdmins.map((admName) => {
                    const isSel = admName === selectedName;
                    const simStats = computeSimPerformanceStats(getPersonSimEvals(admName));
                    return (
                      <button
                        key={`adm_pick_${admName}`}
                        type="button"
                        onClick={() => {
                          setInspectedName(admName);
                          void onRefreshSync();
                        }}
                        className={`w-full text-left rounded-xl border px-3 py-2 transition-colors flex items-center justify-between gap-2 ${
                          isSel
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-transparent hover:border-[var(--line)] hover:bg-[var(--surface)]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="h-7 w-7 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-bold text-[10px] grid place-items-center shrink-0">
                            {initials(admName)}
                          </span>
                          <div className="min-w-0">
                            <strong className="text-xs text-[var(--ink)] block truncate">
                              {admName}
                            </strong>
                            <span className="text-[10px] font-mono-num text-[var(--muted)] block truncate">
                              {simStats.totalEvaluated > 0
                                ? `${simStats.totalEvaluated} casos · Média 5c: ${simStats.avgScoreLast5 ?? '—'}%`
                                : 'Nenhum teste avaliado ainda'}
                            </span>
                          </div>
                        </div>
                        <StatusBadge tone="info">ADM</StatusBadge>
                      </button>
                    );
                  })}
                </div>
              )}

              {filteredList.length === 0 && filteredAdmins.length === 0 && (
                <p className="text-xs text-[var(--muted)] text-center py-6">
                  Nenhuma colaboradora encontrada.
                </p>
              )}
            </div>
          </div>

          {/* Right: Detailed Performance & Grades */}
          <div className="p-5 overflow-y-auto space-y-4 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--line)]">
              <div className="flex items-center gap-3">
                <span className="h-11 w-11 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-bold text-sm grid place-items-center shrink-0">
                  {initials(selectedName)}
                </span>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-lg font-bold text-[var(--ink)]">{selectedName}</h3>
                    <StatusBadge tone="info">{selectedSub}</StatusBadge>
                    {!isSelectedAdmin && (
                      <>
                        <StatusBadge tone={selectedLock.unlocked ? 'ok' : 'warn'}>
                          {selectedLock.unlocked ? 'Trainee Liberado' : 'Trainee com Cadeado'}
                        </StatusBadge>
                        <StatusBadge tone={selectedRecUnlocked ? 'ok' : 'warn'}>
                          {selectedRecUnlocked ? 'Reciclagem Liberada' : 'Reciclagem com Cadeado'}
                        </StatusBadge>
                      </>
                    )}
                    {selectedSimStats.avgScoreLast5 !== null && (
                      <StatusBadge tone={selectedSimStats.avgScoreLast5 >= 75 ? 'ok' : 'warn'}>
                        Média 5 casos: {selectedSimStats.avgScoreLast5}%
                      </StatusBadge>
                    )}
                    {selectedGrades.avg !== null && (
                      <StatusBadge tone={selectedGrades.avg >= 70 ? 'ok' : 'warn'}>
                        Média geral: {selectedGrades.avg}% ({selectedGrades.vals.length}{' '}
                        {selectedGrades.vals.length === 1 ? 'nota' : 'notas'})
                      </StatusBadge>
                    )}
                  </div>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    {isSelectedAdmin
                      ? 'Perfil de Administração realizando testes e validações nos simuladores.'
                      : `Etapa atual: ${selectedSummary.currentStageLabel} · ${selectedLock.reason}`}
                  </p>
                </div>
              </div>

              {!isSelectedAdmin && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onToggleOpsAccess(selectedName, !selectedLock.unlocked)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold hover:border-[var(--accent)] whitespace-nowrap"
                  >
                    {selectedLock.unlocked ? (
                      <>
                        <Lock className="h-3.5 w-3.5 text-amber-600" />
                        Travar Trainee
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Desbloquear Trainee
                      </>
                    )}
                  </button>
                  {onToggleReciclagemAccess && (
                    <button
                      type="button"
                      onClick={() => onToggleReciclagemAccess(selectedName, !selectedRecUnlocked)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold hover:border-[var(--accent)] whitespace-nowrap"
                    >
                      {selectedRecUnlocked ? (
                        <>
                          <Lock className="h-3.5 w-3.5 text-amber-600" />
                          Travar Reciclagem + Difíceis
                        </>
                      ) : (
                        <>
                          <Unlock className="h-3.5 w-3.5 text-[var(--accent)]" />
                          Liberar Reciclagem + Difíceis
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onSelectCollaborator(selectedName);
                      onGoView('trainee');
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] px-3.5 py-1.5 font-semibold hover:brightness-105 whitespace-nowrap"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    Acompanhar no Portal
                  </button>
                  {onRemoveCollaborator && collaborators.length > 1 && (
                    confirmRemovePerson === selectedName ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onRemoveCollaborator(selectedName);
                            setConfirmRemovePerson(null);
                            const nextTarget =
                              collaborators.find((c) => c !== selectedName) || '';
                            if (nextTarget) setInspectedName(nextTarget);
                          }}
                          className="inline-flex items-center gap-1 rounded-xl bg-[var(--danger)] text-white px-3 py-1.5 font-semibold whitespace-nowrap"
                        >
                          Confirmar remoção
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemovePerson(null)}
                          className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 font-semibold text-[var(--muted)] hover:text-[var(--ink)]"
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRemovePerson(selectedName)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold text-[var(--danger)] hover:border-[var(--danger)] whitespace-nowrap"
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                        Tirar da equipe
                      </button>
                    )
                  )}
                </div>
              )}
            </div>

            {/* 1. Notas das Provas Trainee */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="font-bold text-sm text-[var(--ink)] flex items-center gap-1.5">
                  <Award className="h-4 w-4 text-[var(--accent)]" />
                  Notas do Treinamento Trainee (3 Dias + Final Hard)
                </h4>
                <span className="font-mono-num text-[11px] font-bold text-[var(--accent)]">
                  {selectedSummary.completedStages}/4 provas aprovadas
                </span>
              </div>

              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {STAGE_META.map((st) => {
                  const score = selectedProgress.best[st.key];
                  const tries = selectedProgress.tries[st.key] || 0;
                  const dt = selectedProgress.date[st.key];
                  const passed = score !== undefined && score >= st.min;
                  return (
                    <div
                      key={st.key}
                      className={`rounded-xl border p-3 space-y-1.5 ${
                        passed
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/40'
                          : 'border-[var(--line)] bg-[var(--surface-2)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-[var(--ink)] truncate">{st.label}</span>
                      </div>
                      <div className="flex items-baseline justify-between">
                        <strong
                          className={`font-display text-2xl tabular-nums ${
                            score === undefined
                              ? 'text-[var(--muted)]'
                              : passed
                                ? 'text-[var(--accent)]'
                                : 'text-[var(--danger)]'
                          }`}
                        >
                          {score !== undefined ? `${score}%` : '—'}
                        </strong>
                        <StatusBadge
                          tone={score === undefined ? 'neutral' : passed ? 'ok' : 'bad'}
                        >
                          {score === undefined ? 'Pendente' : passed ? 'Aprovada' : 'Reprovada'}
                        </StatusBadge>
                      </div>
                      <p className="text-[11px] text-[var(--muted)] font-mono-num">
                        Mín. {st.min}% · Tent. {tries}/{st.maxTries}
                        {dt ? ` · ${dt}` : ''}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 1.5 Desempenho nos Simulados (Roteiro Padrão) · Média de 5 casos & Tempo de resposta */}
            <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--surface-2)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-sm text-[var(--ink)] flex items-center gap-1.5">
                    <BarChart3 className="h-4 w-4 text-[var(--accent)]" />
                    Desempenho nos Simulados · Média de 5 Casos & Tempo de Resposta
                  </h4>
                  <p className="text-[11px] text-[var(--muted)]">
                    Exclusivo da Administração · Avaliação automática do Roteiro Padrão e agilidade no chat.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRubricGuide((v) => !v)}
                  className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  {showRubricGuide ? 'Ocultar critérios (100 pts)' : 'Como está sendo avaliado'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5">
                  <span className="text-[10px] font-bold uppercase text-[var(--muted)] block">
                    Média de 5 casos
                  </span>
                  <strong
                    className={`font-display text-xl tabular-nums ${
                      selectedSimStats.avgScoreLast5 === null
                        ? 'text-[var(--muted)]'
                        : selectedSimStats.avgScoreLast5 >= 75
                          ? 'text-[var(--accent)]'
                          : 'text-amber-600'
                    }`}
                  >
                    {selectedSimStats.avgScoreLast5 !== null
                      ? `${selectedSimStats.avgScoreLast5}%`
                      : '—'}
                  </strong>
                  <span className="text-[10px] text-[var(--muted)] block">
                    Últimos {Math.min(5, selectedSimStats.totalEvaluated)} casos
                  </span>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5">
                  <span className="text-[10px] font-bold uppercase text-[var(--muted)] block">
                    Tempo de resposta
                  </span>
                  <strong className="font-display text-xl tabular-nums text-[var(--ink)] inline-flex items-center gap-1">
                    <Clock className="h-4 w-4 text-[var(--accent)]" />
                    {formatResponseTime(selectedSimStats.avgResponseSecAll)}
                  </strong>
                  <span className="text-[10px] text-[var(--muted)] block">
                    Finalização: {formatResponseTime(selectedSimStats.avgResolutionSecAll)}
                  </span>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5">
                  <span className="text-[10px] font-bold uppercase text-[var(--muted)] block">
                    Média geral simulados
                  </span>
                  <strong className="font-display text-xl tabular-nums text-[var(--ink)]">
                    {selectedSimStats.avgScoreAll !== null
                      ? `${selectedSimStats.avgScoreAll}%`
                      : '—'}
                  </strong>
                  <span className="text-[10px] text-[var(--muted)] block">
                    Mínimo aprovação: 75%
                  </span>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5">
                  <span className="text-[10px] font-bold uppercase text-[var(--muted)] block">
                    Casos solucionados
                  </span>
                  <strong className="font-display text-xl tabular-nums text-[var(--ink)]">
                    {selectedSimStats.approvedCount}/{selectedSimStats.totalEvaluated}
                  </strong>
                  <span className="text-[10px] text-[var(--muted)] block">
                    Respondidos e resolvidos
                  </span>
                </div>
              </div>

              {showRubricGuide && (
                <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 space-y-2">
                  <strong className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent)] block">
                    Critérios de Avaliação (100 pontos · Aprovação ≥ 75% + Perguntas e Solução)
                  </strong>
                  <div className="grid sm:grid-cols-2 gap-2">
                    {RUBRIC_GUIDE.map((item) => (
                      <div
                        key={item.name}
                        className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <strong className="text-[11px] text-[var(--ink)]">{item.name}</strong>
                          <span className="font-mono-num text-[11px] font-bold text-[var(--accent)]">
                            {item.max} pts
                          </span>
                        </div>
                        <p className="text-[10px] text-[var(--muted)] mt-0.5">{item.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {onEvaluateSimulation && (() => {
                const liveIds = new Set(allRespondedPatients.map((p) => p.id));
                const priorEvalByCaseId = new Map<string, SimulationCaseEval>();
                selectedSimEvals.forEach((ev) => {
                  if (!liveIds.has(ev.caseId)) {
                    const prev = priorEvalByCaseId.get(ev.caseId);
                    if (!prev || ev.evaluatedAt > prev.evaluatedAt) {
                      priorEvalByCaseId.set(ev.caseId, ev);
                    }
                  }
                });
                const priorEvalCases = Array.from(priorEvalByCaseId.values());
                const priorFiltered =
                  gradeDeptFilter === 'Todos'
                    ? priorEvalCases
                    : priorEvalCases.filter((ev) => ev.deptKey === gradeDeptFilter);
                const totalRespondedAll = allRespondedPatients.length + priorEvalCases.length;

                return (
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <strong className="text-[11px] text-[var(--ink)] block">
                          Avaliar contexto dos chats respondidos para {selectedName}
                        </strong>
                        <span className="text-[10px] text-[var(--muted)] block">
                          {allRespondedPatients.length > 0
                            ? `${totalRespondedAll} chat${totalRespondedAll === 1 ? '' : 's'} respondido${totalRespondedAll === 1 ? '' : 's'} (${allRespondedPatients.length} com transcrição salva para avaliar agora).`
                            : priorEvalCases.length > 0
                              ? `${totalRespondedAll} chat${totalRespondedAll === 1 ? '' : 's'} respondido${totalRespondedAll === 1 ? '' : 's'} e já avaliado${totalRespondedAll === 1 ? '' : 's'} no histórico abaixo.`
                              : `Mostra somente os chats em que ${selectedName} respondeu no simulador, avaliando perguntas, tempo de resposta e solução do caso.`}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {respondedCasesCount > 0 && (
                          <button
                            type="button"
                            disabled={gradingBusy}
                            onClick={() => void handleGradeAllResponded()}
                            className="rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold hover:brightness-95 whitespace-nowrap disabled:opacity-60"
                          >
                            {gradingBusy ? 'Avaliando...' : `Avaliar respondidos (${respondedCasesCount})`}
                          </button>
                        )}
                        {onResetSim && (
                          <button
                            type="button"
                            onClick={() => onResetSim(selectedName)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--danger)] hover:border-[var(--danger)] whitespace-nowrap"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Resetar simulações
                          </button>
                        )}
                        {onClearSimEvaluations && selectedSimEvals.length > 0 && (
                          confirmClearPerson === selectedName ? (
                            <button
                              type="button"
                              onClick={() => {
                                onClearSimEvaluations(selectedName);
                                setConfirmClearPerson(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-[var(--danger)] text-white px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap"
                            >
                              Confirmar limpar notas
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmClearPerson(selectedName)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--muted)] hover:text-[var(--danger)] whitespace-nowrap"
                            >
                              <Trash2 className="h-3 w-3" />
                              Limpar notas
                            </button>
                          )
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <select
                        value={gradeDeptFilter}
                        onChange={(e) => setGradeDeptFilter(e.target.value)}
                        aria-label="Filtrar simulador por setor"
                        className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--ink)]"
                      >
                        <option value="Todos">Todos respondidos ({totalRespondedAll})</option>
                        {TRAIN_DEPTS.map((d) => {
                          const liveCnt = allRespondedPatients.filter((p) => p.key === d.key).length;
                          const histCnt = priorEvalCases.filter((ev) => ev.deptKey === d.key).length;
                          return (
                            <option key={d.key} value={d.key}>
                              {d.nome} ({liveCnt + histCnt})
                            </option>
                          );
                        })}
                      </select>
                      {respondedSimulatorCases.length > 0 ? (
                        <>
                          <select
                            value={gradePatientId}
                            onChange={(e) => setGradePatientId(e.target.value)}
                            aria-label="Selecionar caso respondido para levantar nota"
                            className="flex-1 min-w-[220px] rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--ink)]"
                          >
                            {respondedSimulatorCases.map((p) => {
                              const respCount = getCollaboratorOpMessages(p.msgs).length;
                              return (
                                <option key={p.id} value={p.id}>
                                  {p.nome} · {p.dept} ({respCount} resp. · {p.atend})
                                </option>
                              );
                            })}
                          </select>
                          <button
                            type="button"
                            disabled={gradingBusy}
                            onClick={() => void handleGradeSelectedNow()}
                            className="rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] px-3 py-1.5 text-[11px] font-semibold hover:brightness-105 whitespace-nowrap disabled:opacity-60"
                          >
                            {gradingBusy ? 'Avaliando...' : 'Levantar nota'}
                          </button>
                        </>
                      ) : priorFiltered.length > 0 ? (
                        <span className="text-[11px] text-[var(--ink)]">
                          <strong>{priorFiltered.length} chat{priorFiltered.length === 1 ? '' : 's'} já avaliado{priorFiltered.length === 1 ? '' : 's'}:</strong>{' '}
                          {priorFiltered.map((ev) => `${ev.patientName} (${ev.score}%)`).join(', ')}. Novos chats respondidos no simulador aparecerão aqui para reavaliar.
                        </span>
                      ) : (
                        <span className="text-[11px] text-[var(--muted)] italic">
                          Nenhum chat respondido neste filtro ainda. Responda no simulador para liberar a avaliação contextual.
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}

              {selectedSimEvals.length > 0 && (
                <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1">
                  {selectedSimEvals
                    .slice()
                    .reverse()
                    .map((ev) => (
                      <div
                        key={ev.id}
                        className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <strong className="text-xs text-[var(--ink)] truncate">
                              {ev.patientName}
                            </strong>
                            <span className="text-[10px] text-[var(--muted)]">{ev.dept}</span>
                            <StatusBadge tone={ev.approved ? 'ok' : 'bad'}>
                              {ev.score}% · {ev.approved ? 'Aprovado' : 'Reforçar'}
                            </StatusBadge>
                          </div>
                          <span className="font-mono-num text-[10px] text-[var(--muted)]">
                            Finalização: {formatResponseTime(ev.resolutionTimeSec)} · Resp: {formatResponseTime(ev.avgResponseSec)} ·{' '}
                            {new Date(ev.evaluatedAt).toLocaleString('pt-BR', {
                              day: '2-digit',
                              month: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {ev.criteria.map((c) => (
                            <span
                              key={c.key}
                              title={c.detail}
                              className="rounded-md border border-[var(--line)] bg-[var(--surface-2)] px-2 py-0.5 text-[10px] font-mono-num"
                            >
                              {c.label}: <strong>{c.earned}/{c.max}</strong>
                            </span>
                          ))}
                        </div>
                        {ev.improvements.length > 0 && (
                          <p className="text-[10px] text-amber-700 dark:text-amber-300">
                            Pontos a ajustar: {ev.improvements.join(' · ')}
                          </p>
                        )}
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* 2. Desempenho Geral: Simulador, Reciclagem, Trilha, Cronograma */}
            <div className="grid sm:grid-cols-2 gap-3">
              {/* Práticas do Roteiro */}
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <strong className="flex items-center gap-1.5 text-[var(--ink)]">
                    <Bot className="h-4 w-4 text-[var(--accent)]" />
                    Práticas no Roteiro Padrão
                  </strong>
                  <span className="font-mono-num font-bold text-[var(--accent)]">
                    {selectedSummary.practicesDone}/{selectedSummary.totalPractices} práticas
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface)] overflow-hidden border border-[var(--line)]">
                  <div
                    className="h-full bg-[var(--accent)] transition-all"
                    style={{
                      width: `${Math.round(
                        (selectedSummary.practicesDone / Math.max(1, selectedSummary.totalPractices)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-[var(--muted)]">
                  Notas levantadas no simulador:{' '}
                  <strong className="text-[var(--ink)] font-mono-num">
                    {selectedSimStats.approvedCount || selectedProgress.aiCasesApproved || 0} aprovados
                  </strong>{' '}
                  de{' '}
                  <strong className="text-[var(--ink)] font-mono-num">
                    {selectedSimStats.totalEvaluated || selectedProgress.aiCasesEvaluated || 0} avaliados
                  </strong>
                  .
                </p>
              </div>

              {/* Reciclagem */}
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <strong className="flex items-center gap-1.5 text-[var(--ink)]">
                    <RefreshCw className="h-4 w-4 text-[var(--accent)]" />
                    Reciclagem (Veteranas)
                  </strong>
                  <div className="flex items-center gap-1.5">
                    <StatusBadge tone={selectedRecUnlocked ? 'ok' : 'warn'}>
                      {selectedRecUnlocked ? 'Liberada ADM' : 'Com cadeado'}
                    </StatusBadge>
                    <StatusBadge
                      tone={
                        selectedRec.status === 'Aprovada'
                          ? 'ok'
                          : selectedRec.status === 'Em reciclagem'
                            ? 'info'
                            : 'neutral'
                      }
                    >
                      {selectedRec.status}
                    </StatusBadge>
                  </div>
                </div>
                <div className="flex items-center justify-between font-mono-num text-[11px]">
                  <span className="text-[var(--muted)]">
                    Checklist: {selectedRec.checklistDone}/{selectedRec.checklistTotal} ({selectedRec.pct}%)
                  </span>
                  <span className="font-bold text-[var(--ink)]">
                    Nota: {selectedRecRaw.examBest !== undefined ? `${selectedRecRaw.examBest}%` : '—'} (mín.{' '}
                    {RECICLAGEM_MIN}%)
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] text-[var(--muted)]">
                    Tentativas: <strong className="text-[var(--ink)]">{selectedRecRaw.examTries}</strong> ·
                    Calibrações abertas:{' '}
                    <strong className="text-[var(--ink)]">
                      {selectedRecRaw.calibracoes.filter((c) => !c.resolvido).length}
                    </strong>
                  </p>
                  {onToggleReciclagemAccess && (
                    <button
                      type="button"
                      onClick={() => onToggleReciclagemAccess(selectedName, !selectedRecUnlocked)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                    >
                      {selectedRecUnlocked ? (
                        <>
                          <Lock className="h-3 w-3 text-amber-600" />
                          Travar cadeado
                        </>
                      ) : (
                        <>
                          <Unlock className="h-3 w-3 text-[var(--accent)]" />
                          Liberar para {selectedName.split(' ')[0]}
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* Trilha */}
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <strong className="flex items-center gap-1.5 text-[var(--ink)]">
                    <ClipboardCheck className="h-4 w-4 text-[var(--accent)]" />
                    Trilha de Integração
                  </strong>
                  <span className="font-mono-num font-bold text-[var(--accent)]">
                    {selectedSummary.trilhaPct}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface)] overflow-hidden border border-[var(--line)]">
                  <div
                    className="h-full bg-[var(--accent)] transition-all"
                    style={{ width: `${selectedSummary.trilhaPct}%` }}
                  />
                </div>
                <p className="text-[11px] text-[var(--muted)]">
                  {selectedSummary.trilhaPct >= 100
                    ? selectedTrilha?.completedAt
                      ? `Trilha concluída e salva em ${new Date(selectedTrilha.completedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })} — Treinamento Trainee liberado automaticamente.`
                      : 'Trilha concluída 100% — Treinamento Trainee liberado automaticamente.'
                    : 'Ao completar 100%, o Treinamento Trainee é liberado automaticamente.'}
                </p>
              </div>

              {/* Cronograma */}
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <strong className="flex items-center gap-1.5 text-[var(--ink)]">
                    <CalendarCheck className="h-4 w-4 text-[var(--accent)]" />
                    Cronograma Semanal
                  </strong>
                  <span className="font-mono-num text-[11px] font-bold text-[var(--ink)]">
                    {dominaCount}/{cronoEntries.length || 7} domina
                  </span>
                </div>
                {cronoEntries.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {cronoEntries.slice(0, 7).map(([subName, val]) => (
                      <span
                        key={subName}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold border ${
                          val.nivel === 'Domina'
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]'
                        }`}
                      >
                        {subName}: {val.nivel || (val.pratica ? 'Praticou' : 'Em andamento')}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--muted)]">
                    Nenhum registro preenchido no Cronograma Semanal ainda.
                  </p>
                )}
              </div>
            </div>

            {/* 3. Notas de Quizzes da Trilha & Observações Registradas */}
            {(trilhaQuizzes.length > 0 ||
              selectedCrono?.obsGeral ||
              selectedRecRaw.obsLideranca ||
              cronoObsList.length > 0 ||
              selectedRecRaw.calibracoes.length > 0) && (
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2.5">
                <strong className="text-xs font-bold text-[var(--ink)] block">
                  Notas da Trilha & Observações da Liderança
                </strong>

                {trilhaQuizzes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {trilhaQuizzes.map(([stageKey, val]) => (
                      <span
                        key={stageKey}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold"
                      >
                        <span className="text-[var(--muted)] uppercase">{stageKey}:</span>
                        <strong className="font-mono-num text-[var(--accent)]">{val}%</strong>
                      </span>
                    ))}
                  </div>
                )}

                {selectedCrono?.obsGeral && (
                  <p className="text-[11px] text-[var(--ink)] bg-[var(--surface)] rounded-lg border border-[var(--line)] px-3 py-2">
                    <strong>Obs. Cronograma:</strong> {selectedCrono.obsGeral}
                  </p>
                )}

                {selectedRecRaw.obsLideranca && (
                  <p className="text-[11px] text-[var(--ink)] bg-[var(--surface)] rounded-lg border border-[var(--line)] px-3 py-2">
                    <strong>Obs. Reciclagem:</strong> {selectedRecRaw.obsLideranca}
                  </p>
                )}

                {cronoObsList.length > 0 && (
                  <div className="space-y-1">
                    {cronoObsList.map((item) => (
                      <p
                        key={item.subName}
                        className="text-[11px] text-[var(--muted)] bg-[var(--surface)] rounded-lg border border-[var(--line)] px-3 py-1.5"
                      >
                        <strong className="text-[var(--ink)]">{item.subName}:</strong> {item.obs}
                      </p>
                    ))}
                  </div>
                )}

                {selectedRecRaw.calibracoes.length > 0 && (
                  <div className="space-y-1">
                    {selectedRecRaw.calibracoes.map((c) => (
                      <p
                        key={c.id}
                        className="text-[11px] text-[var(--muted)] bg-[var(--surface)] rounded-lg border border-[var(--line)] px-3 py-1.5"
                      >
                        <strong className="text-[var(--ink)]">Calibração ({c.tema}):</strong>{' '}
                        {c.observacao}{' '}
                        <span className="font-mono-num">
                          ({c.resolvido ? 'Resolvido' : 'Em aberto'})
                        </span>
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--line)]">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSelectCollaborator(selectedName);
                    onGoView('reciclagem');
                    onClose();
                  }}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
                >
                  Abrir Reciclagem dela
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectCollaborator(selectedName);
                    onGoView('trilha');
                    onClose();
                  }}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
                >
                  Abrir Trilha dela
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectCollaborator(selectedName);
                    onGoView('treinamento');
                    onClose();
                  }}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 font-semibold hover:border-[var(--accent)]"
                >
                  Abrir Cronograma dela
                </button>
              </div>
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                Dados sincronizados em tempo real
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
