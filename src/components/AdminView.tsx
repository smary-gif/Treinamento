import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  Clock,
  FolderUp,
  Info,
  Loader2,
  Mic,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Square,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  Video,
  Volume2,
} from 'lucide-react';
import {
  canonicalPersonKey,
  DEFAULT_CONFIG,
  DEFAULT_LEADERSHIP,
  EQUIPE,
  OFFICIAL_SUBSETORES_VERSION,
  TRAIN_DEPTS,
} from '../data/defaults';
import { OFFICIAL_VIDEO_VERSION, SUBSECTOR_VIDEOS } from '../data/subsectorVideos';
import type {
  AiVoiceProfile,
  EditableVideoScene,
  EditableVideoScript,
  PortalConfig,
  RoteiroRule,
  SimulationCaseEval,
} from '../types';
import {
  computeSimPerformanceStats,
  filterValidEvaluations,
  formatResponseTime,
} from '../utils/evaluation';
import { cloneData } from '../utils/helpers';
import { canonicalMapMergeAll, mergeSimEvaluations } from '../utils/persistenceMerge';
import { StatusBadge } from './StatusBadge';
import { VoiceConfigPanel } from './VoiceConfigPanel';

type AdminTab = 'geral' | 'deptos' | 'templates' | 'videos' | 'desempenho';

const SUBSECTOR_OPTIONS = [
  'Trainee',
  'Auditoria',
  'Chat geral',
  'Agendamento e reagendamento',
  'Confirmação',
  'Suporte aos pacientes',
  'Suporte aos médicos',
  'Solicitações',
];

const VISUAL_TYPES: Array<{ value: EditableVideoScene['visualType']; label: string }> = [
  { value: 'chat', label: 'Atendimento / Chat' },
  { value: 'agendamento', label: 'Agendamento' },
  { value: 'confirmacao', label: 'Confirmação' },
  { value: 'crm', label: 'CRM / Acompanhamento' },
  { value: 'reagendamento', label: 'Reagendamento' },
  { value: 'medicos', label: 'Suporte aos Médicos' },
  { value: 'kanban', label: 'Kanban / Solicitações' },
];

interface AdminViewProps {
  cfg: PortalConfig;
  onSaveConfig: (next: PortalConfig) => void;
  teamSubsectors?: Record<string, string>;
  onUpdateTeamSubsectors?: (next: Record<string, string>) => void;
  videoOverrides?: Record<string, EditableVideoScript>;
  sharedSceneAudios?: Record<string, string>;
  sharedVoiceProfile?: AiVoiceProfile | null;
  onSaveSharedBundle?: (payload: {
    cfg: PortalConfig;
    teamSubsectors: Record<string, string>;
    videoOverrides: Record<string, EditableVideoScript>;
    sceneAudioUrls: Record<string, string>;
    sharedVoiceProfile: AiVoiceProfile | null;
  }) => Promise<void>;
  onToast: (msg: string) => void;
  aiConfigured?: boolean;
  speakerName?: string;
  voiceProfile?: AiVoiceProfile | null;
  onUpdateVoiceProfile?: (next: AiVoiceProfile | null) => void;
  simEvaluationsByPerson?: Record<string, SimulationCaseEval[]>;
  collaborators?: string[];
  onAddCollaborator?: (name: string, subsector?: string) => void;
  onRemoveCollaborator?: (name: string) => void;
  adminTesterNames?: string[];
  onResetSim?: () => void;
  onClearSimEvaluations?: (personName: string) => void;
}

function buildInitialVideosMap(
  overrides: Record<string, EditableVideoScript>
): Record<string, EditableVideoScript> {
  const map: Record<string, EditableVideoScript> = {};
  Object.keys(SUBSECTOR_VIDEOS).forEach((k) => {
    const ov = overrides[k];
    map[k] = cloneData(
      ov && ov.version === OFFICIAL_VIDEO_VERSION ? ov : SUBSECTOR_VIDEOS[k]
    );
  });
  Object.keys(overrides).forEach((k) => {
    const ov = overrides[k];
    if (!map[k] && ov && ov.version === OFFICIAL_VIDEO_VERSION) {
      map[k] = cloneData(ov);
    }
  });
  return map;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Erro ao ler áudio.'));
    reader.readAsDataURL(blob);
  });
}

export function AdminView({
  cfg,
  onSaveConfig,
  teamSubsectors = {},
  onUpdateTeamSubsectors,
  videoOverrides = {},
  sharedSceneAudios = {},
  sharedVoiceProfile = null,
  onSaveSharedBundle,
  onToast,
  aiConfigured = false,
  speakerName = 'Colaboradora',
  voiceProfile = null,
  onUpdateVoiceProfile,
  simEvaluationsByPerson = {},
  collaborators = [],
  onAddCollaborator,
  onRemoveCollaborator,
  adminTesterNames = [],
  onResetSim,
  onClearSimEvaluations,
}: AdminViewProps) {
  const [tab, setTab] = useState<AdminTab>('geral');
  const [selectedPerfPerson, setSelectedPerfPerson] = useState<string>('');
  const [newCollabName, setNewCollabName] = useState('');
  const [newCollabSubsector, setNewCollabSubsector] = useState('Trainee');
  const [confirmRemoveCollab, setConfirmRemoveCollab] = useState<string | null>(null);
  const [draft, setDraft] = useState<PortalConfig>(() => cloneData(cfg));
  const [subsectorsDraft, setSubsectorsDraft] = useState<Record<string, string>>(() => ({
    ...teamSubsectors,
  }));
  const [videosDraft, setVideosDraft] = useState<Record<string, EditableVideoScript>>(() =>
    buildInitialVideosMap(videoOverrides)
  );
  const [audiosDraft, setAudiosDraft] = useState<Record<string, string>>(() => ({
    ...sharedSceneAudios,
  }));
  const [sharedVoiceDraft, setSharedVoiceDraft] = useState<AiVoiceProfile | null>(
    sharedVoiceProfile
  );
  const [activeVideoKey, setActiveVideoKey] = useState<string>(
    () => Object.keys(SUBSECTOR_VIDEOS)[0] || 'geral'
  );
  const [dirty, setDirty] = useState(false);
  const [savingAll, setSavingAll] = useState(false);

  // Shared audio upload/record state per sceneId
  const [uploadingSceneId, setUploadingSceneId] = useState<string | null>(null);
  const [recordingSceneId, setRecordingSceneId] = useState<string | null>(null);
  const [recordSecs, setRecordSecs] = useState(0);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const fileTargetSceneRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recStreamRef = useRef<MediaStream | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!dirty) {
      setDraft(cloneData(cfg));
      setSubsectorsDraft({ ...teamSubsectors });
      setVideosDraft(buildInitialVideosMap(videoOverrides));
      setAudiosDraft({ ...sharedSceneAudios });
      setSharedVoiceDraft(sharedVoiceProfile);
    }
  }, [cfg, teamSubsectors, videoOverrides, sharedSceneAudios, sharedVoiceProfile, dirty]);

  useEffect(() => {
    return () => {
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      if (recStreamRef.current) recStreamRef.current.getTracks().forEach((t) => t.stop());
      if (previewAudioRef.current) previewAudioRef.current.pause();
    };
  }, []);

  const updateDraft = (updater: (d: PortalConfig) => PortalConfig) => {
    setDraft((prev) => updater(cloneData(prev)));
    setDirty(true);
  };

  const updateVideoScript = (
    videoKey: string,
    updater: (v: EditableVideoScript) => EditableVideoScript
  ) => {
    setVideosDraft((prev) => {
      const updated = updater(cloneData(prev[videoKey] || SUBSECTOR_VIDEOS[videoKey]));
      return {
        ...prev,
        [videoKey]: { ...updated, version: OFFICIAL_VIDEO_VERSION },
      };
    });
    setDirty(true);
  };

  const uploadAudioBlobToServer = async (targetSceneId: string, blob: Blob, mimeType: string) => {
    setUploadingSceneId(targetSceneId);
    try {
      const audioBase64 = await blobToBase64(blob);
      const resp = await fetch('/api/shared/audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sceneId: targetSceneId,
          audioBase64,
          mimeType,
        }),
      });
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        onToast(data.error || 'Erro ao enviar áudio compartilhado para o servidor.');
        return;
      }
      const nextAudios = { ...audiosDraft, [targetSceneId]: data.url };
      setAudiosDraft(nextAudios);
      setDirty(true);
      onToast(
        'Áudio enviado para o servidor (/shared-media)! Clique em "Salvar e publicar para todas" para fixar no portal.'
      );
    } catch {
      onToast('Não foi possível enviar o arquivo de áudio ao servidor.');
    } finally {
      setUploadingSceneId(null);
    }
  };

  const handleTriggerFileUpload = (sceneId: string) => {
    fileTargetSceneRef.current = sceneId;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const sceneId = fileTargetSceneRef.current;
    if (!file || !sceneId) return;
    await uploadAudioBlobToServer(sceneId, file, file.type || 'audio/mpeg');
  };

  const stopRecordingStream = () => {
    if (recTimerRef.current) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (recStreamRef.current) {
      recStreamRef.current.getTracks().forEach((t) => t.stop());
      recStreamRef.current = null;
    }
    recorderRef.current = null;
    setRecordingSceneId(null);
    setRecordSecs(0);
  };

  const handleToggleRecordSharedAudio = async (sceneId: string) => {
    if (recordingSceneId) {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      onToast('Microfone indisponível neste navegador. Use "Subir áudio".');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;

      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        const finalMime = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: finalMime });
        stopRecordingStream();
        if (blob.size > 0) {
          void uploadAudioBlobToServer(sceneId, blob, finalMime);
        }
      };

      setRecordingSceneId(sceneId);
      setRecordSecs(0);
      recTimerRef.current = window.setInterval(() => setRecordSecs((s) => s + 1), 1000);
      recorder.start();
    } catch {
      stopRecordingStream();
      onToast('Permita o uso do microfone ou envie um arquivo de áudio (.mp3 / .wav).');
    }
  };

  const handlePreviewSharedAudio = (sceneId: string, url: string) => {
    if (playingAudioId === sceneId && previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
      setPlayingAudioId(null);
      return;
    }
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }
    const audio = new Audio(url);
    previewAudioRef.current = audio;
    setPlayingAudioId(sceneId);
    audio.onended = () => {
      previewAudioRef.current = null;
      setPlayingAudioId(null);
    };
    audio.onerror = () => {
      previewAudioRef.current = null;
      setPlayingAudioId(null);
    };
    void audio.play().catch(() => setPlayingAudioId(null));
  };

  const handleRemoveSharedAudio = async (sceneId: string, url: string) => {
    const fileName = url.split('/').pop();
    if (fileName && url.startsWith('/shared-media/')) {
      try {
        await fetch(`/api/shared/audio/${encodeURIComponent(fileName)}`, {
          method: 'DELETE',
        });
      } catch {
        // ignore network deletion errors and clear reference anyway
      }
    }
    setAudiosDraft((prev) => {
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
    setDirty(true);
    onToast('Áudio compartilhado removido desta cena.');
  };

  const handleSaveAll = async () => {
    const cleaned = cloneData(draft);
    cleaned.pacientesSimulados = Math.max(
      8,
      Math.min(30, Number(cleaned.pacientesSimulados) || 15)
    );
    cleaned.atalhos = cleaned.atalhos.map((a) => ({
      cmd: a.cmd.trim().startsWith('/') ? a.cmd.trim() : `/${a.cmd.trim()}`,
      texto: a.texto,
    }));
    cleaned.roteiroCustom = (cleaned.roteiroCustom || [])
      .map((r) => ({
        id: r.id || `rot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        setor: (r.setor || 'todos').trim(),
        gatilho: r.gatilho.trim(),
        resposta: r.resposta.trim(),
      }))
      .filter((r) => r.gatilho && r.resposta);
    if (!cleaned.filtroDepartamentos.includes('Todos')) {
      cleaned.filtroDepartamentos.unshift('Todos');
    }

    cleaned.subsetoresVersion = OFFICIAL_SUBSETORES_VERSION;
    onSaveConfig(cleaned);
    onUpdateTeamSubsectors?.(subsectorsDraft);

    const customOverrides: Record<string, EditableVideoScript> = {};
    Object.entries(videosDraft).forEach(([k, val]) => {
      const def = SUBSECTOR_VIDEOS[k];
      if (!def || JSON.stringify(val) !== JSON.stringify(def)) {
        customOverrides[k] = { ...val, version: OFFICIAL_VIDEO_VERSION };
      }
    });

    if (onSaveSharedBundle) {
      setSavingAll(true);
      try {
        await onSaveSharedBundle({
          cfg: cleaned,
          teamSubsectors: subsectorsDraft,
          videoOverrides: customOverrides,
          sceneAudioUrls: audiosDraft,
          sharedVoiceProfile: sharedVoiceDraft,
        });
      } finally {
        setSavingAll(false);
      }
    }

    setDirty(false);
    onToast('Tudo salvo e publicado para todas as colaboradoras!');
  };

  const handleResetDefaults = () => {
    setDraft(cloneData(DEFAULT_CONFIG));
    setVideosDraft(buildInitialVideosMap({}));
    setDirty(true);
    onToast('Padrões restaurados no rascunho. Clique em "Salvar e publicar" para aplicar.');
  };

  const activeVideo = videosDraft[activeVideoKey] || SUBSECTOR_VIDEOS[activeVideoKey];

  return (
    <div className="max-w-[1440px] mx-auto space-y-5 pb-20">
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleFileChange}
        className="hidden"
      />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-[var(--muted)]">Somente coordenação / instrutora</p>
          <h1 className="text-2xl font-bold mt-0.5">Administração Completa do Portal</h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            Edite textos, regras, níveis, subsetores da equipe, templates, atalhos, videoaulas e
            áudios compartilhados para todas as colaboradoras.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2" role="tablist">
        {(
          [
            { key: 'geral', label: 'Geral, Liderança & Equipe', icon: Users },
            { key: 'deptos', label: 'Departamentos, Guia 4.1–4.4 & Subsetores', icon: FolderUp },
            { key: 'templates', label: 'Templates, Atalhos & Roteiro Padrão', icon: CheckCircle2 },
            { key: 'videos', label: 'Vídeos & Áudios (Para todas)', icon: Video },
            { key: 'desempenho', label: 'Desempenho & Notas (ADM)', icon: BarChart3 },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-ink)]'
                  : 'bg-[var(--surface)] border-[var(--line)] hover:border-[var(--accent)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: GERAL & EQUIPE */}
      {tab === 'geral' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <h2 className="text-base font-bold">Identidade e Regras de Simulação</h2>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Nome do portal</span>
                <input
                  type="text"
                  value={draft.portalNome}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, portalNome: e.target.value }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                />
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Subtítulo</span>
                <input
                  type="text"
                  value={draft.portalSub}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, portalSub: e.target.value }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                />
              </label>
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>Pacientes simulados por setor (8 a 30)</span>
                  <input
                    type="number"
                    min={8}
                    max={30}
                    value={draft.pacientesSimulados}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        pacientesSimulados: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                  />
                </label>
                <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>Data início do cronograma</span>
                  <input
                    type="date"
                    value={draft.treinoInicio}
                    onChange={(e) =>
                      updateDraft((d) => ({ ...d, treinoInicio: e.target.value }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                  />
                </label>
              </div>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Texto sobre evolução e promoção</span>
                <textarea
                  rows={3}
                  value={draft.promocao}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, promocao: e.target.value }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                />
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Pontos de padrão de qualidade (1 por linha)</span>
                <textarea
                  rows={4}
                  value={(draft.aprimorarPadrao || []).join('\n')}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      aprimorarPadrao: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                />
              </label>
            </section>

            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <h2 className="text-base font-bold">Liderança, Treinamento & Ordem</h2>
              <div className="grid sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>Treinadora</span>
                  <input
                    type="text"
                    value={(draft.lideranca || DEFAULT_LEADERSHIP).treinadora || draft.madrinha.nome}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        lideranca: {
                          ...(d.lideranca || DEFAULT_LEADERSHIP),
                          treinadora: e.target.value,
                        },
                        madrinha: { ...d.madrinha, nome: e.target.value },
                      }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                  />
                </label>
                <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>Coordenadora</span>
                  <input
                    type="text"
                    value={(draft.lideranca || DEFAULT_LEADERSHIP).coordenadora}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        lideranca: {
                          ...(d.lideranca || DEFAULT_LEADERSHIP),
                          coordenadora: e.target.value,
                        },
                      }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                  />
                </label>
                <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>Liderança</span>
                  <input
                    type="text"
                    value={(draft.lideranca || DEFAULT_LEADERSHIP).lideranca}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        lideranca: {
                          ...(d.lideranca || DEFAULT_LEADERSHIP),
                          lideranca: e.target.value,
                        },
                      }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                  />
                </label>
                <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>Liderança em treinamento</span>
                  <input
                    type="text"
                    value={(draft.lideranca || DEFAULT_LEADERSHIP).liderancaTreinamento}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        lideranca: {
                          ...(d.lideranca || DEFAULT_LEADERSHIP),
                          liderancaTreinamento: e.target.value,
                        },
                      }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                  />
                </label>
              </div>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Cargo da Treinadora</span>
                <input
                  type="text"
                  value={draft.madrinha.cargo}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      madrinha: { ...d.madrinha, cargo: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] font-normal"
                />
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Aviso informativo do Apadrinhamento</span>
                <textarea
                  rows={2}
                  value={draft.madrinha.aviso}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      madrinha: { ...d.madrinha, aviso: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                />
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Colaboradoras na fila / cronograma (1 por linha)</span>
                <textarea
                  rows={4}
                  value={(draft.treinoOrdem || []).join('\n')}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      treinoOrdem: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                />
              </label>
            </section>
          </div>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold">Incluir, Remover e Gerenciar Colaboradoras</h2>
                <p className="text-xs text-[var(--muted)]">
                  Inclua novas meninas ou remova colaboradoras e ajuste o subsetor de cada uma para toda a equipe.
                </p>
              </div>
              {onAddCollaborator && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = newCollabName.trim();
                    if (!clean) return;
                    onAddCollaborator(clean, newCollabSubsector);
                    setNewCollabName('');
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    value={newCollabName}
                    onChange={(e) => setNewCollabName(e.target.value)}
                    placeholder="Nome da nova menina..."
                    aria-label="Nome da nova colaboradora"
                    className="w-48 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <select
                    value={newCollabSubsector}
                    onChange={(e) => setNewCollabSubsector(e.target.value)}
                    aria-label="Subsetor da nova colaboradora"
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)]"
                  >
                    {SUBSECTOR_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] px-3 py-1.5 text-xs font-semibold hover:brightness-105 whitespace-nowrap"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Incluir menina
                  </button>
                </form>
              )}
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {(collaborators.length ? collaborators : EQUIPE.map((m) => m.nome)).map((collabName) => {
                const canonKey = canonicalPersonKey(collabName);
                const known = EQUIPE.find((m) => canonicalPersonKey(m.nome) === canonKey);
                const displayApelido = known?.apelido || collabName;
                const displayFull = known?.nome || collabName;
                const currentSub =
                  subsectorsDraft[canonKey] ||
                  subsectorsDraft[displayFull] ||
                  subsectorsDraft[collabName] ||
                  known?.subsetor ||
                  'Trainee';
                const isConfirming = confirmRemoveCollab === collabName;
                return (
                  <div
                    key={collabName}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <strong className="text-xs block truncate">{displayApelido}</strong>
                      <span className="text-[11px] text-[var(--muted)] block truncate">
                        {displayFull}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <select
                        value={currentSub}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setSubsectorsDraft((prev) => {
                            const next = { ...prev };
                            delete next[displayFull];
                            delete next[collabName];
                            next[canonKey] = nextVal;
                            return next;
                          });
                          setDirty(true);
                        }}
                        className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold max-w-[140px]"
                      >
                        {Array.from(new Set([...SUBSECTOR_OPTIONS, currentSub])).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                      {onRemoveCollaborator && (collaborators.length ? collaborators.length : EQUIPE.length) > 1 && (
                        isConfirming ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                onRemoveCollaborator(collabName);
                                setConfirmRemoveCollab(null);
                              }}
                              className="rounded-lg bg-[var(--danger)] text-white px-2 py-1 text-[10px] font-bold whitespace-nowrap"
                            >
                              Sim
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveCollab(null)}
                              className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-1.5 py-1 text-[10px] text-[var(--muted)]"
                            >
                              Não
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveCollab(collabName)}
                            title={`Tirar ${displayApelido} da equipe`}
                            aria-label={`Remover ${displayApelido}`}
                            className="h-7 w-7 rounded-lg border border-[var(--line)] bg-[var(--surface)] grid place-items-center text-[var(--danger)] hover:border-[var(--danger)]"
                          >
                            <UserMinus className="h-3.5 w-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Níveis de Evolução e Carreira</h2>
              <button
                type="button"
                onClick={() =>
                  updateDraft((d) => ({
                    ...d,
                    niveis: [...(d.niveis || []), { nome: 'Novo nível', desc: '' }],
                  }))
                }
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                <Plus className="h-3.5 w-3.5" />
                Adicionar nível
              </button>
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              {(draft.niveis || []).map((nv, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={nv.nome}
                      onChange={(e) =>
                        updateDraft((d) => {
                          d.niveis[idx].nome = e.target.value;
                          return d;
                        })
                      }
                      className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((d) => {
                          d.niveis.splice(idx, 1);
                          return d;
                        })
                      }
                      className="text-xs text-[var(--danger)] px-1.5"
                    >
                      Remover
                    </button>
                  </div>
                  <input
                    type="text"
                    value={nv.desc}
                    onChange={(e) =>
                      updateDraft((d) => {
                        d.niveis[idx].desc = e.target.value;
                        return d;
                      })
                    }
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                  />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: DEPARTAMENTOS & SUBSETORES */}
      {tab === 'deptos' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <h2 className="text-base font-bold">Filas & Departamentos</h2>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Barra "Selecionar departamento para trabalhar" (1 por linha)</span>
                <textarea
                  rows={6}
                  value={draft.filtroDepartamentos.join('\n')}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      filtroDepartamentos: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                />
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                <span>Lista do botão "Departamento" (encaminhar chat)</span>
                <textarea
                  rows={7}
                  value={draft.encaminharDepartamentos.join('\n')}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      encaminharDepartamentos: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                />
              </label>
            </section>

            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <h2 className="text-base font-bold">Guia de Confirmação (4.1 a 4.4)</h2>
              <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                {draft.guia.map((step, i) => (
                  <div
                    key={i}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2"
                  >
                    <div className="grid sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={step.quando}
                        onChange={(e) =>
                          updateDraft((d) => {
                            d.guia[i].quando = e.target.value;
                            return d;
                          })
                        }
                        className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-xs font-mono-num"
                      />
                      <input
                        type="text"
                        value={step.titulo}
                        onChange={(e) =>
                          updateDraft((d) => {
                            d.guia[i].titulo = e.target.value;
                            return d;
                          })
                        }
                        className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold"
                      />
                    </div>
                    <input
                      type="text"
                      value={step.texto}
                      onChange={(e) =>
                        updateDraft((d) => {
                          d.guia[i].texto = e.target.value;
                          return d;
                        })
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-xs"
                    />
                    <textarea
                      rows={3}
                      value={step.detalhe}
                      onChange={(e) =>
                        updateDraft((d) => {
                          d.guia[i].detalhe = e.target.value;
                          return d;
                        })
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Passo a Passo dos Subsetores</h2>
              <button
                type="button"
                onClick={() =>
                  updateDraft((d) => ({
                    ...d,
                    subsetores: [
                      ...d.subsetores,
                      {
                        tour: 'geral',
                        nome: 'Novo subsetor',
                        desc: 'Descrição do atendimento.',
                        passos: 'Passo 1\nPasso 2',
                      },
                    ],
                  }))
                }
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                <Plus className="h-3.5 w-3.5" />
                Adicionar subsetor
              </button>
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              {draft.subsetores.map((sub, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={sub.nome}
                      onChange={(e) =>
                        updateDraft((d) => {
                          d.subsetores[idx].nome = e.target.value;
                          return d;
                        })
                      }
                      className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-bold"
                    />
                    <input
                      type="text"
                      value={sub.tour}
                      onChange={(e) =>
                        updateDraft((d) => {
                          d.subsetores[idx].tour = e.target.value;
                          return d;
                        })
                      }
                      title="Chave do tour/vídeo (ex: geral, confirmacao)"
                      className="w-28 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-[11px] font-mono-num"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((d) => {
                          d.subsetores.splice(idx, 1);
                          return d;
                        })
                      }
                      className="text-xs text-[var(--danger)] px-1"
                    >
                      Remover
                    </button>
                  </div>
                  <input
                    type="text"
                    value={sub.desc}
                    onChange={(e) =>
                      updateDraft((d) => {
                        d.subsetores[idx].desc = e.target.value;
                        return d;
                      })
                    }
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-xs"
                  />
                  <textarea
                    rows={4}
                    value={sub.passos}
                    onChange={(e) =>
                      updateDraft((d) => {
                        d.subsetores[idx].passos = e.target.value;
                        return d;
                      })
                    }
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                  />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: TEMPLATES, ATALHOS & ROTEIRO PADRÃO */}
      {tab === 'templates' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <h2 className="text-base font-bold">Templates Meta / Automáticos</h2>
              {(
                [
                  ['agendamento', 'Template de Agendamento'],
                  ['lembrete7h', 'Lembrete das 07:00'],
                  ['lembrete2h', 'Lembrete 2 horas antes'],
                  ['acesso', 'Envio de link de acesso (10min antes)'],
                ] as const
              ).map(([field, label]) => (
                <label key={field} className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                  <span>{label}</span>
                  <textarea
                    rows={4}
                    value={draft.templates[field]}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        templates: { ...d.templates, [field]: e.target.value },
                      }))
                    }
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                  />
                </label>
              ))}
            </section>

            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <h2 className="text-base font-bold">Atalhos de mensagem</h2>
              <p className="text-xs text-[var(--muted)]">
                Use {'{$first_name}'} para inserir o primeiro nome do paciente.
              </p>
              <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
                {draft.atalhos.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-2.5 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={item.cmd}
                        onChange={(e) =>
                          updateDraft((d) => {
                            d.atalhos[idx].cmd = e.target.value;
                            return d;
                          })
                        }
                        className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-xs font-mono-num"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft((d) => {
                            d.atalhos.splice(idx, 1);
                            return d;
                          })
                        }
                        className="text-xs font-semibold text-[var(--danger)] px-2"
                      >
                        Remover
                      </button>
                    </div>
                    <textarea
                      rows={3}
                      value={item.texto}
                      onChange={(e) =>
                        updateDraft((d) => {
                          d.atalhos[idx].texto = e.target.value;
                          return d;
                        })
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() =>
                  updateDraft((d) => {
                    d.atalhos.push({ cmd: '/novo', texto: '' });
                    return d;
                  })
                }
                className="rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
              >
                Adicionar atalho
              </button>
            </section>
          </div>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold">
                  Alimentar Roteiro Padrão (Respostas Simuladas por Palavra-Chave)
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Quando o simulador estiver no modo <strong>Roteiro Padrão</strong>, o paciente
                  verifica estes gatilhos na mensagem da colaboradora antes de seguir a fala padrão.
                  Use <code className="font-mono-num">{'{$nome}'}</code>,{' '}
                  <code className="font-mono-num">{'{$first_name}'}</code>,{' '}
                  <code className="font-mono-num">{'{$email}'}</code> ou{' '}
                  <code className="font-mono-num">{'{medico}'}</code> e separe palavras-chave com{' '}
                  <code className="font-mono-num">;</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  updateDraft((d) => {
                    const nextRule: RoteiroRule = {
                      id: `rot_${Date.now()}`,
                      setor: 'todos',
                      gatilho: 'palavra1; palavra2',
                      resposta: '',
                    };
                    return {
                      ...d,
                      roteiroCustom: [...(d.roteiroCustom || []), nextRule],
                    };
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] px-3 py-1.5 text-xs font-semibold hover:brightness-95 shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Nova regra no Roteiro
              </button>
            </div>

            <div className="grid md:grid-cols-2 gap-3">
              {(draft.roteiroCustom || []).map((rule, idx) => (
                <div
                  key={rule.id || idx}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <select
                      value={rule.setor}
                      onChange={(e) =>
                        updateDraft((d) => {
                          const list = d.roteiroCustom ? [...d.roteiroCustom] : [];
                          list[idx] = { ...list[idx], setor: e.target.value };
                          return { ...d, roteiroCustom: list };
                        })
                      }
                      aria-label="Setor da regra de roteiro"
                      className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold"
                    >
                      <option value="todos">Todos os setores</option>
                      <option value="critico">Somente casos Críticos (Trainee)</option>
                      <option value="reclame_aqui">Somente casos Reclame Aqui</option>
                      {TRAIN_DEPTS.map((dept) => (
                        <option key={dept.key} value={dept.key}>
                          {dept.nome}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((d) => ({
                          ...d,
                          roteiroCustom: (d.roteiroCustom || []).filter((_, i) => i !== idx),
                        }))
                      }
                      className="text-xs font-semibold text-[var(--danger)] px-2"
                    >
                      Remover
                    </button>
                  </div>

                  <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                    <span>Se a atendente escrever (separe gatilhos por ;)</span>
                    <input
                      type="text"
                      value={rule.gatilho}
                      placeholder="Ex.: cpf; comprovante; rastreio; /devido"
                      onChange={(e) =>
                        updateDraft((d) => {
                          const list = d.roteiroCustom ? [...d.roteiroCustom] : [];
                          list[idx] = { ...list[idx], gatilho: e.target.value };
                          return { ...d, roteiroCustom: list };
                        })
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                    />
                  </label>

                  <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                    <span>Resposta do paciente / médico simulado</span>
                    <textarea
                      rows={2}
                      value={rule.resposta}
                      placeholder="Escreva como o paciente deve reagir a essa fala..."
                      onChange={(e) =>
                        updateDraft((d) => {
                          const list = d.roteiroCustom ? [...d.roteiroCustom] : [];
                          list[idx] = { ...list[idx], resposta: e.target.value };
                          return { ...d, roteiroCustom: list };
                        })
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                    />
                  </label>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: VÍDEOS & ÁUDIOS COMPARTILHADOS */}
      {tab === 'videos' && (
        <div className="space-y-4">
          {/* Guia claro de como subir áudios para todas terem acesso */}
          <section className="rounded-2xl border border-[var(--accent)] bg-[var(--accent-soft)] p-5 space-y-2.5">
            <div className="flex items-start gap-2.5">
              <Info className="h-5 w-5 text-[var(--accent)] shrink-0 mt-0.5" />
              <div className="space-y-1.5 text-xs">
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  Como subir áudios e editar vídeos para TODAS as colaboradoras terem acesso
                </h2>
                <ol className="list-decimal list-inside space-y-1 text-[var(--ink)] leading-relaxed">
                  <li>
                    Escolha o subsetor abaixo e localize a cena que deseja alterar (ou adicione uma
                    nova cena / vídeo externo).
                  </li>
                  <li>
                    Clique em <strong>"Subir áudio (.mp3/.wav/.ogg/.m4a)"</strong> ou{' '}
                    <strong>"Gravar áudio pelo microfone"</strong> dentro da cena. O arquivo é salvo
                    diretamente no servidor em <code className="font-mono-num">public/shared-media/</code>.
                  </li>
                  <li>
                    Clique no botão verde <strong>"Salvar e publicar alterações"</strong> no rodapé
                    para gravar em <code className="font-mono-num">portal-content.json</code>. Assim,
                    qualquer trainee ou veterana que abrir o portal passará a ouvir esse áudio
                    automaticamente.
                  </li>
                  <li>
                    <strong>Para salvar também no seu repositório do GitHub:</strong> após publicar os
                    áudios aqui, clique no ícone de Commit/Push do GitHub no topo do AI Studio para
                    enviar os arquivos de <code className="font-mono-num">public/shared-media/</code>{' '}
                    para a sua conta.
                  </li>
                </ol>
              </div>
            </div>
          </section>

          {/* Voz oficial compartilhada + Voz pessoal */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-sm font-bold">
                  Voz Oficial da Coordenação (IA compartilhada para todas)
                </h3>
                {sharedVoiceDraft?.enabled && (
                  <span className="text-[11px] font-semibold text-[var(--accent)]">
                    Ativa para toda equipe
                  </span>
                )}
              </div>
              <VoiceConfigPanel
                speakerName={`Coordenação (${speakerName})`}
                aiConfigured={aiConfigured}
                voiceProfile={sharedVoiceDraft}
                onUpdateVoiceProfile={(next) => {
                  setSharedVoiceDraft(next);
                  setDirty(true);
                }}
                onToast={onToast}
              />
            </div>

            {onUpdateVoiceProfile && (
              <div className="space-y-2">
                <h3 className="text-sm font-bold px-1">
                  Sua Voz Individual neste Navegador (Trainee / Teste local)
                </h3>
                <VoiceConfigPanel
                  speakerName={speakerName}
                  aiConfigured={aiConfigured}
                  voiceProfile={voiceProfile}
                  onUpdateVoiceProfile={onUpdateVoiceProfile}
                  onToast={onToast}
                />
              </div>
            )}
          </div>

          {/* Editor de Videoaulas por Subsetor */}
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold">Editor das Videoaulas por Subsetor</h2>
                <p className="text-xs text-[var(--muted)]">
                  Edite títulos, narrações (legendas), pontos de atenção, link de vídeo externo e
                  áudio oficial de cada cena.
                </p>
              </div>
              {activeVideo && (
                <button
                  type="button"
                  onClick={() => {
                    const def = SUBSECTOR_VIDEOS[activeVideoKey];
                    if (!def) return;
                    setVideosDraft((prev) => ({
                      ...prev,
                      [activeVideoKey]: cloneData(def),
                    }));
                    setDirty(true);
                    onToast(`Roteiro de "${def.title}" restaurado para o padrão.`);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Restaurar vídeo padrão
                </button>
              )}
            </div>

            {/* Subsector video tabs */}
            <div className="flex flex-wrap gap-1.5">
              {Object.values(SUBSECTOR_VIDEOS).map((vid) => (
                <button
                  key={vid.key}
                  type="button"
                  onClick={() => setActiveVideoKey(vid.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    activeVideoKey === vid.key
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-ink)]'
                      : 'bg-[var(--surface-2)] border-[var(--line)] hover:border-[var(--accent)]'
                  }`}
                >
                  {vid.title.replace('Videoaula · ', '')}
                </button>
              ))}
            </div>

            {activeVideo && (
              <div className="space-y-4 pt-2 border-t border-[var(--line)]">
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                    <span>Título do vídeo</span>
                    <input
                      type="text"
                      value={activeVideo.title}
                      onChange={(e) =>
                        updateVideoScript(activeVideoKey, (v) => ({
                          ...v,
                          title: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                    />
                  </label>
                  <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                    <span>Subtítulo</span>
                    <input
                      type="text"
                      value={activeVideo.subtitle}
                      onChange={(e) =>
                        updateVideoScript(activeVideoKey, (v) => ({
                          ...v,
                          subtitle: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                    />
                  </label>
                  <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                    <span>Resumo de duração</span>
                    <input
                      type="text"
                      value={activeVideo.totalLabel}
                      onChange={(e) =>
                        updateVideoScript(activeVideoKey, (v) => ({
                          ...v,
                          totalLabel: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                    />
                  </label>
                  <label className="block space-y-1 text-xs font-semibold text-[var(--muted)]">
                    <span>Link externo do vídeo (opcional)</span>
                    <input
                      type="url"
                      placeholder="https://..."
                      value={activeVideo.externalVideoUrl || ''}
                      onChange={(e) =>
                        updateVideoScript(activeVideoKey, (v) => ({
                          ...v,
                          externalVideoUrl: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--ink)] font-normal"
                    />
                  </label>
                </div>

                {/* Cenas do vídeo */}
                <div className="space-y-3">
                  {activeVideo.scenes.map((sc, sIdx) => {
                    const sharedUrl = audiosDraft[sc.id] || sc.audioUrl;
                    const isRec = recordingSceneId === sc.id;
                    const isUploading = uploadingSceneId === sc.id;
                    const isPlaying = playingAudioId === sc.id;

                    return (
                      <div
                        key={sc.id}
                        className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="h-6 w-6 rounded-full bg-[var(--accent)] text-[var(--accent-ink)] text-[11px] font-bold grid place-items-center">
                              {sIdx + 1}
                            </span>
                            <strong className="text-xs font-bold">{sc.title}</strong>
                            {sharedUrl && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-semibold">
                                <Volume2 className="h-3 w-3" />
                                Áudio compartilhado ativo
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              updateVideoScript(activeVideoKey, (v) => ({
                                ...v,
                                scenes: v.scenes.filter((_, idx) => idx !== sIdx),
                              }))
                            }
                            className="text-xs font-semibold text-[var(--danger)] hover:underline"
                          >
                            Remover cena
                          </button>
                        </div>

                        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                            <span>Título da cena</span>
                            <input
                              type="text"
                              value={sc.title}
                              onChange={(e) =>
                                updateVideoScript(activeVideoKey, (v) => {
                                  v.scenes[sIdx].title = e.target.value;
                                  return v;
                                })
                              }
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                            />
                          </label>
                          <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                            <span>Rótulo de tela</span>
                            <input
                              type="text"
                              value={sc.screenLabel}
                              onChange={(e) =>
                                updateVideoScript(activeVideoKey, (v) => {
                                  v.scenes[sIdx].screenLabel = e.target.value;
                                  return v;
                                })
                              }
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                            />
                          </label>
                          <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                            <span>Ícone visual</span>
                            <select
                              value={sc.visualType}
                              onChange={(e) =>
                                updateVideoScript(activeVideoKey, (v) => {
                                  v.scenes[sIdx].visualType = e.target
                                    .value as EditableVideoScene['visualType'];
                                  return v;
                                })
                              }
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                            >
                              {VISUAL_TYPES.map((vt) => (
                                <option key={vt.value} value={vt.value}>
                                  {vt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                            <span>Duração (segundos)</span>
                            <input
                              type="number"
                              min={4}
                              max={120}
                              value={sc.durationSec}
                              onChange={(e) =>
                                updateVideoScript(activeVideoKey, (v) => {
                                  v.scenes[sIdx].durationSec = Number(e.target.value) || 10;
                                  return v;
                                })
                              }
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                            />
                          </label>
                        </div>

                        <div className="grid md:grid-cols-2 gap-2.5">
                          <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                            <span>Narração / Legenda exibida</span>
                            <textarea
                              rows={3}
                              value={sc.narration}
                              onChange={(e) =>
                                updateVideoScript(activeVideoKey, (v) => {
                                  v.scenes[sIdx].narration = e.target.value;
                                  return v;
                                })
                              }
                              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                            />
                          </label>
                          <div className="space-y-2">
                            <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                              <span>Ponto de atenção (Callout)</span>
                              <input
                                type="text"
                                value={sc.callout}
                                onChange={(e) =>
                                  updateVideoScript(activeVideoKey, (v) => {
                                    v.scenes[sIdx].callout = e.target.value;
                                    return v;
                                  })
                                }
                                className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                              />
                            </label>
                            <label className="block space-y-1 text-[11px] font-semibold text-[var(--muted)]">
                              <span>3 Passos visuais (separados por ;)</span>
                              <input
                                type="text"
                                value={sc.highlights.join(' ; ')}
                                onChange={(e) =>
                                  updateVideoScript(activeVideoKey, (v) => {
                                    v.scenes[sIdx].highlights = e.target.value
                                      .split(';')
                                      .map((item) => item.trim())
                                      .filter(Boolean)
                                      .slice(0, 3);
                                    return v;
                                  })
                                }
                                className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] font-normal"
                              />
                            </label>
                          </div>
                        </div>

                        {/* Áudio compartilhado no servidor */}
                        <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs">
                            <strong className="block">Áudio oficial desta cena (para todas)</strong>
                            <span className="text-[11px] text-[var(--muted)] font-mono-num">
                              {sharedUrl ? sharedUrl : 'Nenhum áudio enviado — usando voz IA / padrão.'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isUploading}
                              onClick={() => handleToggleRecordSharedAudio(sc.id)}
                              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                                isRec
                                  ? 'bg-[var(--danger)] text-white'
                                  : 'bg-[var(--accent)] text-[var(--accent-ink)]'
                              }`}
                            >
                              {isRec ? (
                                <>
                                  <Square className="h-3 w-3 fill-current" />
                                  Parar ({recordSecs}s)
                                </>
                              ) : (
                                <>
                                  <Mic className="h-3.5 w-3.5" />
                                  Gravar áudio
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={isUploading}
                              onClick={() => handleTriggerFileUpload(sc.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold hover:border-[var(--accent)]"
                            >
                              {isUploading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                              ) : (
                                <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
                              )}
                              Subir áudio (.mp3/.wav)
                            </button>

                            {sharedUrl && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handlePreviewSharedAudio(sc.id, sharedUrl)}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold"
                                >
                                  {isPlaying ? (
                                    <Pause className="h-3.5 w-3.5 text-[var(--accent)]" />
                                  ) : (
                                    <Play className="h-3.5 w-3.5 text-[var(--accent)]" />
                                  )}
                                  {isPlaying ? 'Pausar' : 'Ouvir'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveSharedAudio(sc.id, sharedUrl)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2.5 py-1.5 text-xs font-semibold text-[var(--danger)]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Remover
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() =>
                      updateVideoScript(activeVideoKey, (v) => ({
                        ...v,
                        scenes: [
                          ...v.scenes,
                          {
                            id: `${activeVideoKey}_${Date.now()}`,
                            title: `0${v.scenes.length + 1}. Nova etapa`,
                            screenLabel: 'ClickCannabis · Novo módulo',
                            narration: 'Descreva aqui a narração e orientação oficial desta cena.',
                            visualType: 'chat',
                            highlights: ['Passo 1', 'Passo 2', 'Passo 3'],
                            callout: 'Ponto de atenção importante para a colaboradora.',
                            durationSec: 12,
                          },
                        ],
                      }))
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Adicionar nova cena neste vídeo
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 5: DESEMPENHO & NOTAS (EXCLUSIVO ADM) */}
      {tab === 'desempenho' && (() => {
        const seenCanon = new Set<string>();
        const personKeys: string[] = [];
        [...collaborators, ...adminTesterNames, ...Object.keys(simEvaluationsByPerson)]
          .filter(Boolean)
          .forEach((raw) => {
            const k = canonicalPersonKey(raw);
            if (!seenCanon.has(k)) {
              seenCanon.add(k);
              personKeys.push(raw);
            }
          });

        const rows = personKeys.map((name) => {
          const evals =
            canonicalMapMergeAll(simEvaluationsByPerson, name, canonicalPersonKey, (acc, cur) =>
              mergeSimEvaluations(acc || [], cur)
            ) || [];
          const stats = computeSimPerformanceStats(evals);
          const isAdmTester = adminTesterNames.includes(name);
          const cKey = canonicalPersonKey(name);
          const subsector = isAdmTester
            ? 'Administração'
            : teamSubsectors[cKey] ||
              teamSubsectors[name] ||
              EQUIPE.find((m) => canonicalPersonKey(m.nome) === cKey)?.subsetor ||
              'Trainee';
          return { name, isAdmTester, subsector, evals, stats };
        });

        const allEvals = filterValidEvaluations(Object.values(simEvaluationsByPerson).flat());
        const globalStats = computeSimPerformanceStats(allEvals);
        const approvalPct = globalStats.totalEvaluated
          ? Math.round((globalStats.approvedCount / globalStats.totalEvaluated) * 100)
          : null;
        const activeInspection =
          rows.find((r) => r.name === selectedPerfPerson) ||
          rows.find((r) => r.evals.length > 0) ||
          rows[0];

        return (
          <div className="space-y-4">
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <span className="text-[11px] font-bold uppercase text-[var(--muted)] block">
                  Casos avaliados (Total)
                </span>
                <strong className="font-display text-2xl text-[var(--ink)] tabular-nums">
                  {globalStats.totalEvaluated}
                </strong>
                <span className="text-xs text-[var(--muted)] block mt-0.5">
                  Roteiro Padrão (somente ADM)
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <span className="text-[11px] font-bold uppercase text-[var(--muted)] block">
                  Média últimos 5 casos
                </span>
                <strong className="font-display text-2xl text-[var(--accent)] tabular-nums">
                  {globalStats.avgScoreLast5 !== null ? `${globalStats.avgScoreLast5}%` : '—'}
                </strong>
                <span className="text-xs text-[var(--muted)] block mt-0.5">
                  Meta de aprovação: ≥ 75%
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <span className="text-[11px] font-bold uppercase text-[var(--muted)] block">
                  Tempo médio de resposta
                </span>
                <strong className="font-display text-2xl text-[var(--ink)] tabular-nums inline-flex items-center gap-1.5">
                  <Clock className="h-5 w-5 text-[var(--accent)]" />
                  {formatResponseTime(globalStats.avgResponseSecAll)}
                </strong>
                <span className="text-xs text-[var(--muted)] block mt-0.5">
                  Finalização: {formatResponseTime(globalStats.avgResolutionSecAll)} · 5 casos:{' '}
                  {formatResponseTime(globalStats.avgResponseSecLast5)}
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <span className="text-[11px] font-bold uppercase text-[var(--muted)] block">
                  Casos solucionados
                </span>
                <strong className="font-display text-2xl text-[var(--ink)] tabular-nums">
                  {approvalPct !== null ? `${approvalPct}%` : '—'}
                </strong>
                <span className="text-xs text-[var(--muted)] block mt-0.5">
                  {globalStats.approvedCount} aprovados de {globalStats.totalEvaluated}
                </span>
              </div>
            </section>

            <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold">
                    Levantamento por Colaboradora & Testes ADM (Chats respondidos)
                  </h2>
                  <p className="text-xs text-[var(--muted)]">
                    Avalia somente chats respondidos nos simuladores (contexto, solução do caso e tempo de resposta), visível apenas para a Administração.
                  </p>
                </div>
                {onResetSim && (
                  <button
                    type="button"
                    onClick={onResetSim}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--danger)] hover:border-[var(--danger)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Resetar simulações
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--line)] text-[11px] uppercase text-[var(--muted)]">
                      <th className="py-2 pr-3">Nome</th>
                      <th className="py-2 pr-3">Perfil / Subsetor</th>
                      <th className="py-2 pr-3">Casos avaliados</th>
                      <th className="py-2 pr-3">Média de 5 casos</th>
                      <th className="py-2 pr-3">Média geral</th>
                      <th className="py-2 pr-3">Tempo de resposta</th>
                      <th className="py-2 pr-3">Solucionados</th>
                      <th className="py-2 text-right">Detalhes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const pct = r.stats.totalEvaluated
                        ? Math.round((r.stats.approvedCount / r.stats.totalEvaluated) * 100)
                        : null;
                      const isSel = activeInspection?.name === r.name;
                      return (
                        <tr
                          key={r.name}
                          className={`border-b border-[var(--line)]/70 ${
                            isSel ? 'bg-[var(--accent-soft)]/40' : 'hover:bg-[var(--surface-2)]/60'
                          }`}
                        >
                          <td className="py-2.5 pr-3 font-semibold text-[var(--ink)]">
                            <span className="inline-flex items-center gap-1.5">
                              {r.name}
                              {r.isAdmTester && <StatusBadge tone="info">ADM</StatusBadge>}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 text-[var(--muted)]">{r.subsector}</td>
                          <td className="py-2.5 pr-3 font-mono-num">{r.stats.totalEvaluated}</td>
                          <td className="py-2.5 pr-3 font-mono-num font-bold">
                            {r.stats.avgScoreLast5 !== null ? (
                              <StatusBadge tone={r.stats.avgScoreLast5 >= 75 ? 'ok' : 'warn'}>
                                {r.stats.avgScoreLast5}%
                              </StatusBadge>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-2.5 pr-3 font-mono-num">
                            {r.stats.avgScoreAll !== null ? `${r.stats.avgScoreAll}%` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono-num">
                            {formatResponseTime(r.stats.avgResponseSecAll)}{' '}
                            <span className="text-[10px] text-[var(--muted)]">
                              (fim: {formatResponseTime(r.stats.avgResolutionSecAll)})
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono-num">
                            {pct !== null ? `${pct}%` : '—'}
                          </td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => setSelectedPerfPerson(r.name)}
                              className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--accent)]"
                            >
                              Ver casos
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
                <h3 className="text-sm font-bold text-[var(--ink)]">
                  Como os simulados estão sendo avaliados (100 pontos)
                </h3>
                <p className="text-xs text-[var(--muted)]">
                  Avalia apenas chats efetivamente respondidos pela equipe (aprovação ≥ 75% com as perguntas respondidas e o caso solucionado):
                </p>
                <div className="space-y-2 text-xs">
                  {[
                    ['Respondeu o que foi perguntado', '35 pts', 'Analisa o contexto turno a turno para confirmar se todas as dúvidas e regras do paciente ou médico foram respondidas.'],
                    ['Caso do paciente solucionado', '30 pts', 'Verifica se o problema foi resolvido no chat/CRM e concluído corretamente como Resolvido.'],
                    ['Tempo de resposta', '20 pts', 'Mede o tempo médio de resposta às mensagens do contato (≤ 25s = 20 pts; ≤ 45s = 18 pts) e o tempo total até finalizar.'],
                    ['Acolhimento e clareza sem jargão', '15 pts', 'Saudação empática, objetividade e nenhum vazamento de termos internos (pipeline, nota interna, /atalho).'],
                  ].map(([title, pts, desc]) => (
                    <div
                      key={title}
                      className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-[var(--ink)]">{title}</strong>
                        <span className="font-mono-num font-bold text-[var(--accent)]">{pts}</span>
                      </div>
                      <p className="text-[11px] text-[var(--muted)] mt-0.5">{desc}</p>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Histórico avaliado · {activeInspection?.name || 'Selecione'}
                  </h3>
                  <div className="flex items-center gap-2">
                    {activeInspection && activeInspection.stats.avgScoreLast5 !== null && (
                      <StatusBadge tone={activeInspection.stats.avgScoreLast5 >= 75 ? 'ok' : 'warn'}>
                        Média 5 casos: {activeInspection.stats.avgScoreLast5}%
                      </StatusBadge>
                    )}
                    {onClearSimEvaluations && activeInspection && activeInspection.evals.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onClearSimEvaluations(activeInspection.name)}
                        className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--muted)] hover:text-[var(--danger)]"
                      >
                        Limpar notas
                      </button>
                    )}
                  </div>
                </div>

                {!activeInspection || activeInspection.evals.length === 0 ? (
                  <p className="text-xs text-[var(--muted)] py-6 text-center rounded-xl border border-dashed border-[var(--line)]">
                    Nenhum atendimento avaliado para {activeInspection?.name || 'esta pessoa'} ainda. Abra o Simulador ou o Painel da ADM e clique em &quot;Levantar nota&quot;.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                    {activeInspection.evals
                      .slice()
                      .reverse()
                      .map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <strong className="text-[var(--ink)] truncate">{ev.patientName}</strong>
                              <span className="text-[11px] text-[var(--muted)]">{ev.dept}</span>
                              <StatusBadge tone={ev.approved ? 'ok' : 'bad'}>
                                {ev.score}%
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
                          <div className="flex flex-wrap gap-1">
                            {ev.criteria.map((c) => (
                              <span
                                key={c.key}
                                title={c.detail}
                                className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-mono-num"
                              >
                                {c.label}: <strong>{c.earned}/{c.max}</strong>
                              </span>
                            ))}
                          </div>
                          {ev.improvements.length > 0 && (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300">
                              Melhorar: {ev.improvements.join(' · ')}
                            </p>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        );
      })()}

      {/* Barra fixa inferior de publicação */}
      {tab !== 'desempenho' && (
      <div className="sticky bottom-3 flex justify-end z-20">
        <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-xl px-4 py-2.5 flex flex-wrap items-center gap-3">
          <span className="text-xs text-[var(--muted)]">
            {dirty ? 'Alterações pendentes de publicação' : 'Tudo salvo e publicado'}
          </span>
          <button
            type="button"
            onClick={handleResetDefaults}
            className="rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs font-semibold"
          >
            Restaurar padrão
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(cloneData(cfg));
              setSubsectorsDraft({ ...teamSubsectors });
              setVideosDraft(buildInitialVideosMap(videoOverrides));
              setAudiosDraft({ ...sharedSceneAudios });
              setSharedVoiceDraft(sharedVoiceProfile);
              setDirty(false);
            }}
            className="rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs font-semibold"
          >
            Descartar
          </button>
          <button
            type="button"
            disabled={savingAll}
            onClick={() => void handleSaveAll()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] px-4 py-1.5 text-xs font-semibold disabled:opacity-60"
          >
            {savingAll ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>Salvar e publicar para todas</span>
          </button>
        </div>
      </div>
      )}
    </div>
  );
}
