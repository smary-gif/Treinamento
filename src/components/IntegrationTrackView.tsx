import React, { useMemo, useState } from 'react';
import { Award, Bot, CheckCircle2 } from 'lucide-react';
import { canonicalPersonKey, TRILHA_STAGES } from '../data/defaults';
import type { PortalConfig, TrilhaStore } from '../types';
import { canonicalMapMergeAll, mergeTrilhaStore } from '../utils/persistenceMerge';
import { StatusBadge } from './StatusBadge';

export type { TrilhaStore };

interface IntegrationTrackViewProps {
  cfg: PortalConfig;
  trilhaData: Record<string, TrilhaStore>;
  collaborators?: string[];
  onUpdateTrilha: (personName: string, next: TrilhaStore) => void;
  isAdmin: boolean;
  traineeName: string;
  onOpenQuickSim?: (deptKey?: string) => void;
  onToast: (msg: string) => void;
}

const EMPTY_TRILHA: TrilhaStore = { items: {}, quiz: {}, valid: {} };
const ALL_TRILHA_ITEM_IDS = TRILHA_STAGES.flatMap((s) => s.items.map(([id]) => id));
const STAGE_DEPT: Record<string, string> = {
  e1: 'geral',
  e2: 'agendamento',
  e3: 'confirmacao',
  e4: 'solicitacoes',
};

function formatCompletedDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function IntegrationTrackView({
  cfg,
  trilhaData,
  collaborators = [],
  onUpdateTrilha,
  isAdmin,
  traineeName,
  onOpenQuickSim,
  onToast,
}: IntegrationTrackViewProps) {
  const [selectedPerson, setSelectedPerson] = useState<string>('');
  const [quizStates, setQuizStates] = useState<
    Record<string, { answers: Record<number, number>; sent: boolean; score: number }>
  >({});

  const myName = traineeName.trim() || 'Trainee';
  const activePerson = isAdmin && selectedPerson ? selectedPerson : myName;

  const record = useMemo(
    () =>
      canonicalMapMergeAll(trilhaData, activePerson, canonicalPersonKey, (acc, cur) =>
        mergeTrilhaStore(acc, cur, ALL_TRILHA_ITEM_IDS)
      ) || EMPTY_TRILHA,
    [trilhaData, activePerson]
  );

  const totalItems = TRILHA_STAGES.reduce((acc, s) => acc + s.items.length, 0);
  const doneItems = TRILHA_STAGES.reduce(
    (acc, s) => acc + s.items.filter(([id]) => record.items[id]).length,
    0
  );
  const pct = totalItems ? Math.round((doneItems / totalItems) * 100) : 0;
  const isCompleted = pct >= 100;

  const knownPeople = useMemo(() => {
    const byCanon = new Map<string, string>();
    const add = (raw: string) => {
      const clean = raw.trim();
      if (!clean) return;
      const canon = canonicalPersonKey(clean);
      const prev = byCanon.get(canon);
      if (!prev || clean.length > prev.length) {
        byCanon.set(canon, clean);
      }
    };
    add(myName);
    collaborators.forEach(add);
    Object.keys(trilhaData).forEach(add);
    return Array.from(byCanon.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [myName, collaborators, trilhaData]);

  const handleToggleItem = (itemId: string, checked: boolean) => {
    const now = Date.now();
    const nextItems = { ...record.items, [itemId]: checked };
    const nextDone = TRILHA_STAGES.reduce(
      (acc, s) => acc + s.items.filter(([id]) => Boolean(nextItems[id])).length,
      0
    );
    const reached100 = totalItems > 0 && nextDone >= totalItems;
    const nextRecord: TrilhaStore = {
      ...record,
      items: nextItems,
      updatedAt: now,
      itemsUpdatedAt: now,
      ...(reached100
        ? {
            completedAt: record.completedAt || now,
            completedBy: record.completedBy || activePerson,
          }
        : {
            completedAt: undefined,
            completedBy: undefined,
          }),
    };
    onUpdateTrilha(activePerson, nextRecord);
    if (reached100 && !record.completedAt) {
      onToast(`Trilha de ${activePerson} 100% finalizada e salva!`);
    }
  };

  const handleFinalizeTrack = () => {
    if (!isCompleted) {
      onToast(`Conclua os ${totalItems - doneItems} itens restantes para finalizar a Trilha.`);
      return;
    }
    const now = Date.now();
    const nextRecord: TrilhaStore = {
      ...record,
      updatedAt: now,
      itemsUpdatedAt: record.itemsUpdatedAt || now,
      completedAt: record.completedAt || now,
      completedBy: activePerson,
    };
    onUpdateTrilha(activePerson, nextRecord);
    onToast(`Conclusão da Trilha de ${activePerson} salva com sucesso!`);
  };

  const handleAnswerQuiz = (stageId: string, qi: number, oi: number) => {
    const cur = quizStates[stageId] || { answers: {}, sent: false, score: 0 };
    if (cur.sent) return;
    setQuizStates((prev) => ({
      ...prev,
      [stageId]: { ...cur, answers: { ...cur.answers, [qi]: oi } },
    }));
  };

  const handleSubmitQuiz = (stageId: string) => {
    const stage = TRILHA_STAGES.find((s) => s.id === stageId);
    if (!stage) return;
    const cur = quizStates[stageId] || { answers: {}, sent: false, score: 0 };
    if (Object.keys(cur.answers).length < stage.quiz.length) {
      onToast('Responda todas as perguntas do quiz.');
      return;
    }
    const ok = stage.quiz.filter((q, qi) => cur.answers[qi] === q[2]).length;
    const score = Math.round((ok / stage.quiz.length) * 100);
    setQuizStates((prev) => ({
      ...prev,
      [stageId]: { ...cur, sent: true, score },
    }));
    const prevBest = record.quiz[stageId];
    const now = Date.now();
    onUpdateTrilha(activePerson, {
      ...record,
      quiz: {
        ...record.quiz,
        [stageId]: prevBest !== undefined ? Math.max(prevBest, score) : score,
      },
      lastQuizAnswers: {
        ...(record.lastQuizAnswers || {}),
        [stageId]: { ...cur.answers },
      },
      updatedAt: now,
    });
    onToast(`Quiz da etapa salvo (${score}%).`);
  };

  const handleValidateStage = (stageId: string) => {
    if (!isAdmin) return;
    const now = Date.now();
    const nextValid = { ...record.valid };
    if (nextValid[stageId]) {
      delete nextValid[stageId];
    } else {
      nextValid[stageId] = { by: cfg.madrinha.nome || 'Instrutora', at: now };
    }
    onUpdateTrilha(activePerson, {
      ...record,
      valid: nextValid,
      validUpdatedAt: now,
      updatedAt: now,
    });
    onToast('Validação da etapa atualizada e salva.');
  };

  return (
    <div className="max-w-[1360px] mx-auto space-y-5">
      <div>
        <p className="text-xs text-[var(--muted)]">Desenvolvimento & Treinamento</p>
        <h1 className="text-2xl font-bold mt-0.5">Trilha de Integração</h1>
        <p className="text-sm text-[var(--muted)] mt-1">
          Seu caminho estruturado por etapa. Marque o que já concluiu, responda ao quiz de cada
          fase e finalize a trilha para deixar seu progresso salvo.
        </p>
      </div>

      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-[220px]">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent)]">
            {activePerson === myName ? 'Seu progresso' : `Progresso de ${activePerson}`}
          </span>
          <div className="flex items-baseline gap-3">
            <strong className="font-display text-3xl tabular-nums">{pct}%</strong>
            <span className="text-xs text-[var(--muted)] tabular-nums">
              {doneItems} de {totalItems} itens concluídos
            </span>
          </div>
          <div className="h-2 w-60 max-w-full rounded-full bg-[var(--sunk)] overflow-hidden">
            <div
              className="h-full bg-[var(--accent)] transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          {isCompleted && record.completedAt && (
            <p className="text-xs font-semibold text-[var(--accent)] inline-flex items-center gap-1.5 pt-1">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>
                Trilha finalizada e salva em {formatCompletedDateTime(record.completedAt)}
              </span>
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isCompleted && (
            <button
              type="button"
              onClick={handleFinalizeTrack}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] px-3.5 py-2 text-xs font-semibold hover:brightness-105 whitespace-nowrap"
            >
              <Award className="h-4 w-4" />
              {record.completedAt ? 'Trilha finalizada (Salvar novamente)' : 'Finalizar e salvar Trilha'}
            </button>
          )}

          {isAdmin && (
            <label className="flex items-center gap-2 text-xs font-semibold">
              <span>Ver trilha de:</span>
              <select
                value={selectedPerson}
                onChange={(e) => setSelectedPerson(e.target.value)}
                className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-xs"
              >
                <option value="">{myName} (atual)</option>
                {knownPeople
                  .filter((p) => canonicalPersonKey(p) !== canonicalPersonKey(myName))
                  .map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </div>
      </section>

      <div className="space-y-3.5">
        {TRILHA_STAGES.map((stage, idx) => {
          const doneCount = stage.items.filter(([id]) => record.items[id]).length;
          const allDone = doneCount === stage.items.length;
          const valid = record.valid[stage.id];
          const bestQuiz = record.quiz[stage.id];
          const savedAnswers = record.lastQuizAnswers?.[stage.id];
          const qState =
            quizStates[stage.id] ||
            (savedAnswers && bestQuiz !== undefined
              ? { answers: savedAnswers, sent: true, score: bestQuiz }
              : undefined);

          return (
            <section
              key={stage.id}
              className={`rounded-2xl border p-5 space-y-3 bg-[var(--surface)] ${
                allDone ? 'border-[var(--accent)]' : 'border-[var(--line)]'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span
                    className={`h-8 w-8 rounded-full font-bold text-xs grid place-items-center shrink-0 tabular-nums ${
                      allDone
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'bg-[var(--surface-2)] text-[var(--muted)] border border-[var(--line)]'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div>
                    <h2 className="text-base font-bold">{stage.t}</h2>
                    <p className="text-xs text-[var(--muted)]">{stage.d}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onOpenQuickSim && (
                    <button
                      type="button"
                      onClick={() => onOpenQuickSim(STAGE_DEPT[stage.id] || 'geral')}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold hover:border-[var(--accent)] whitespace-nowrap"
                    >
                      <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
                      Praticar no Simulador
                    </button>
                  )}
                  <StatusBadge tone={valid ? 'ok' : allDone ? 'warn' : 'neutral'}>
                    {valid
                      ? `Validada por ${valid.by}`
                      : `${doneCount}/${stage.items.length} itens`}
                  </StatusBadge>
                </div>
              </div>

              <ul className="space-y-2 pt-1">
                {stage.items.map(([id, label]) => (
                  <li key={id}>
                    <label className="inline-flex items-start gap-2.5 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(record.items[id])}
                        onChange={(e) => handleToggleItem(id, e.target.checked)}
                        className="mt-1 h-4 w-4 accent-[var(--accent)]"
                      />
                      <span>{label}</span>
                    </label>
                  </li>
                ))}
              </ul>

              {stage.quiz.length > 0 && (
                <details
                  open={Boolean(quizStates[stage.id])}
                  className="rounded-xl bg-[var(--surface-2)] border border-[var(--line)] p-3.5 text-xs space-y-3"
                >
                  <summary className="cursor-pointer font-bold select-none">
                    Quiz da etapa{' '}
                    {bestQuiz !== undefined ? `· melhor nota: ${bestQuiz}%` : ''}
                  </summary>

                  <div className="space-y-3 pt-2">
                    {stage.quiz.map(([qq, opts, correctIdx], qi) => {
                      const ans = qState?.answers[qi];
                      return (
                        <div key={qi} className="space-y-1.5">
                          <p className="font-semibold text-sm">
                            {qi + 1}. {qq}
                          </p>
                          <div className="grid gap-1.5">
                            {opts.map((opt, oi) => {
                              let cls =
                                'border-[var(--line)] bg-[var(--surface)] hover:border-[var(--accent)]';
                              if (qState?.sent) {
                                if (oi === correctIdx) {
                                  cls =
                                    'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold';
                                } else if (ans === oi) {
                                  cls =
                                    'border-[var(--danger)] bg-[var(--danger-soft)] line-through';
                                }
                              } else if (ans === oi) {
                                cls = 'border-[var(--accent)] bg-[var(--accent-soft)]';
                              }
                              return (
                                <button
                                  key={oi}
                                  type="button"
                                  disabled={Boolean(qState?.sent)}
                                  onClick={() => handleAnswerQuiz(stage.id, qi, oi)}
                                  className={`text-left rounded-lg border px-3 py-2 text-xs ${cls}`}
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                    {qState?.sent ? (
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <span className="font-bold text-sm">
                          Resultado: {qState.score}%{' '}
                          {qState.score >= 75
                            ? '· Aprovado nesta etapa.'
                            : '· Revise os itens e tente novamente.'}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setQuizStates((prev) => ({
                              ...prev,
                              [stage.id]: { answers: {}, sent: false, score: 0 },
                            }))
                          }
                          className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 font-semibold"
                        >
                          Refazer quiz
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleSubmitQuiz(stage.id)}
                        className="rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] px-3.5 py-1.5 font-semibold"
                      >
                        Corrigir quiz
                      </button>
                    )}
                  </div>
                </details>
              )}

              {isAdmin && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => handleValidateStage(stage.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold border ${
                      valid
                        ? 'border-[var(--line)] bg-[var(--surface)]'
                        : 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                    }`}
                  >
                    {valid ? 'Desfazer validação' : 'Validar etapa (madrinha)'}
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
