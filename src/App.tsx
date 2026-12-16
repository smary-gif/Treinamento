import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminMonitorModal } from './components/AdminMonitorModal';
import { AdminView } from './components/AdminView';
import { CoachOverlay } from './components/CoachOverlay';
import { ConfirmationBoardView } from './components/ConfirmationBoardView';
import { ConsultationsView } from './components/ConsultationsView';
import { CrmView } from './components/CrmView';
import { GoogleAccessModal } from './components/GoogleSignInButton';
import { IntegrationTrackView, type TrilhaStore } from './components/IntegrationTrackView';
import { MentorshipView } from './components/MentorshipView';
import { NegotiationModal } from './components/NegotiationModal';
import { PhoneDialerOverlay } from './components/PhoneDialerOverlay';
import { QuickSimulatorDrawer } from './components/QuickSimulatorDrawer';
import { ReagendarView } from './components/ReagendarView';
import { ReciclagemView } from './components/ReciclagemView';
import { ScheduleView } from './components/ScheduleView';
import { Sidebar } from './components/Sidebar';
import { SimulatorView } from './components/SimulatorView';
import { SolicitationDrawer, type SolFormState } from './components/SolicitationDrawer';
import { SolicitationsView } from './components/SolicitationsView';
import { SubsectorsView } from './components/SubsectorsView';
import { TopEnterpriseBar } from './components/TopEnterpriseBar';
import { TraineeView } from './components/TraineeView';
import { auth } from './lib/firebase';
import {
  ensureAdminUserDoc,
  fetchAllFirestoreSnapshot,
  isSignedInVerifiedUser,
  migrateMissingLocalDataToFirestore,
  saveCollaboratorRecordToFirestore,
  savePortalSettingsToFirestore,
  subscribeToPortalFirestore,
  type FirestoreCollaboratorRecordDoc,
  type FirestorePortalSettingsDoc,
} from './lib/firestoreSync';
import {
  initGoogleAuth,
  resolveCollaboratorFromGoogle,
  signInWithGoogle,
  signOutGoogle,
  type GoogleAuthProfile,
} from './lib/googleAuth';
import { Award, Lock, RefreshCw } from 'lucide-react';
import {
  ADMIN_DIRECTORY,
  canonicalPersonKey,
  computeReciclagemStatus,
  computeTraineeSummary,
  createInitialReciclagemByPerson,
  createInitialTraineeByPerson,
  DEFAULT_CONFIG,
  DEFAULT_LEADERSHIP,
  EMPTY_RECICLAGEM_PROGRESS,
  EMPTY_TRAINEE_PROGRESS,
  getCollaboratorList,
  isAdminCollaboratorName,
  MEDS,
  OFFICIAL_SUBSETORES_VERSION,
  resolveAdminFromGoogle,
  TRAIN_DEPTS,
  TRILHA_STAGES,
  generateConsultations,
  generatePatients,
} from './data/defaults';
import { OFFICIAL_VIDEO_VERSION } from './data/subsectorVideos';
import { buildTourSteps } from './data/tours';
import type {
  AiVoiceProfile,
  AppView,
  AtendTabKey,
  CoachStep,
  ConsultationRow,
  CronoRecord,
  EditableVideoScript,
  MentorshipChatMsg,
  MentorshipComment,
  PatientCase,
  PortalConfig,
  ReciclagemPersonProgress,
  SharedPortalContent,
  SimulationCaseEval,
  SolStatus,
  TraineeProgressStore,
} from './types';
import {
  buildScheduledPatientChatMessage,
  syncPatientRecordWithCrm,
} from './utils/crmPipeline';
import { filterValidEvaluations, getCollaboratorOpMessages } from './utils/evaluation';
import { ATEND_TAB, deptKey, nowTime } from './utils/helpers';
import {
  buildPatientSaveSignature,
  canonicalMapLookup,
  canonicalMapMergeAll,
  getCaseLastActivityTs,
  hasCaseProgress,
  mergeCronoRecords,
  mergeMentorshipChats,
  mergeMentorshipComments,
  mergePatientCaseLists,
  mergeReciclagemProgress,
  mergeSimEvaluations,
  mergeTraineeProgress,
  mergeTrilhaStore,
} from './utils/persistenceMerge';

const ALL_TRILHA_ITEM_IDS = TRILHA_STAGES.flatMap((s) => s.items.map(([id]) => id));

function mergeRespondedCaseLists(
  localList: PatientCase[] = [],
  remoteList: PatientCase[] = [],
  resetAt = 0
): PatientCase[] {
  return mergePatientCaseLists(localList, remoteList, resetAt);
}

function sanitizeSavedPatient(p: PatientCase): PatientCase {
  const base = p.typing ? { ...p, typing: false } : p;
  return syncPatientRecordWithCrm(base);
}

function overlaySavedPatients(
  basePatients: PatientCase[],
  savedForPerson: PatientCase[] = []
): PatientCase[] {
  if (!savedForPerson.length) return basePatients.map(sanitizeSavedPatient);
  const savedById = new Map(savedForPerson.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const merged = basePatients.map((p) => {
    const saved = savedById.get(p.id);
    seen.add(p.id);
    if (saved && hasCaseProgress(saved)) {
      const hydrated: PatientCase = {
        ...p,
        ...saved,
        sc: saved.sc?.desc && saved.sc.desc.length > 20 ? saved.sc : p.sc,
        hist:
          saved.hist?.consultas?.length || saved.hist?.entregas?.length
            ? saved.hist
            : p.hist,
        medMsgs: saved.medMsgs?.length ? saved.medMsgs : p.medMsgs,
      };
      return sanitizeSavedPatient(hydrated);
    }
    return sanitizeSavedPatient(p);
  });
  const extras = savedForPerson
    .filter((p) => !seen.has(p.id) && hasCaseProgress(p))
    .map(sanitizeSavedPatient);
  return extras.length ? [...extras, ...merged] : merged;
}

function loadStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveStorage<T>(key: string, value: T) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function normalizeTeamSubsectorsMap(
  raw?: Record<string, string>
): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  Object.entries(raw).forEach(([k, v]) => {
    const cleanVal = String(v || '').trim();
    const canon = canonicalPersonKey(k);
    if (!canon || !cleanVal) return;
    if (k === canon || !out[canon]) {
      out[canon] = cleanVal;
    }
  });
  return out;
}

const SOL_LABEL: Record<SolStatus, string> = {
  pendente: 'Pendente',
  intervencao: 'Intervenção',
  medico: 'Solicitado ao médico',
  atraso: 'Em atraso',
  concluido: 'Concluído',
};

export default function App() {
  const [cfg, setCfg] = useState<PortalConfig>(() => {
    const saved = loadStorage<Partial<PortalConfig>>('ct_cfg_v1', {});
    const needsTrainerUpdate =
      !saved.madrinha?.nome || saved.madrinha.nome === 'Stephanye';
    const savedOrdem = Array.isArray(saved.treinoOrdem)
      ? saved.treinoOrdem.filter((n) => !isAdminCollaboratorName(n))
      : null;
    const keepSavedSubsetores =
      saved.subsetoresVersion === OFFICIAL_SUBSETORES_VERSION &&
      Array.isArray(saved.subsetores) &&
      saved.subsetores.length > 0;
    const baseFilters = Array.isArray(saved.filtroDepartamentos) && saved.filtroDepartamentos.length
      ? saved.filtroDepartamentos.slice()
      : DEFAULT_CONFIG.filtroDepartamentos.slice();
    if (!baseFilters.includes('Reciclagem · Casos Difíceis')) {
      baseFilters.push('Reciclagem · Casos Difíceis');
    }
    const savedRules = Array.isArray(saved.roteiroCustom) ? saved.roteiroCustom : null;
    const defaultRulesById = new Map(
      (DEFAULT_CONFIG.roteiroCustom || []).map((r) => [r.id, r])
    );
    const mergedRoteiro = !savedRules
      ? DEFAULT_CONFIG.roteiroCustom
      : [
          ...(DEFAULT_CONFIG.roteiroCustom || []),
          ...savedRules.filter((r) => !defaultRulesById.has(r.id)),
        ];
    const savedEncaminhar = Array.isArray(saved.encaminharDepartamentos)
      ? saved.encaminharDepartamentos
      : [];
    const upgradedEncaminhar =
      savedEncaminhar.length >= 20
        ? savedEncaminhar
        : DEFAULT_CONFIG.encaminharDepartamentos.slice();
    return {
      ...DEFAULT_CONFIG,
      ...saved,
      filtroDepartamentos: baseFilters,
      encaminharDepartamentos: upgradedEncaminhar,
      roteiroCustom: mergedRoteiro,
      subsetores: keepSavedSubsetores ? saved.subsetores! : DEFAULT_CONFIG.subsetores,
      subsetoresVersion: OFFICIAL_SUBSETORES_VERSION,
      treinoOrdem: savedOrdem && savedOrdem.length ? savedOrdem : DEFAULT_CONFIG.treinoOrdem,
      lideranca: {
        ...DEFAULT_LEADERSHIP,
        ...(saved.lideranca || {}),
        treinadora: saved.lideranca?.treinadora || DEFAULT_LEADERSHIP.treinadora,
      },
      madrinha: needsTrainerUpdate
        ? DEFAULT_CONFIG.madrinha
        : { ...DEFAULT_CONFIG.madrinha, ...(saved.madrinha || {}) },
      templates: { ...DEFAULT_CONFIG.templates, ...(saved.templates || {}) },
    };
  });
  const cfgRef = useRef<PortalConfig>(cfg);
  cfgRef.current = cfg;

  const [customCollaborators, setCustomCollaborators] = useState<string[]>(() =>
    loadStorage<string[]>('ct_custom_collabs_v1', []).filter(
      (n) => !isAdminCollaboratorName(n)
    )
  );

  const collaborators = useMemo(() => {
    const removedKeys = new Set(
      (cfg.removedCollaborators || []).map((n) => canonicalPersonKey(n)).filter(Boolean)
    );
    const base = getCollaboratorList(cfg);
    const seen = new Set(base.map((n) => canonicalPersonKey(n)));
    const merged = [...base];
    customCollaborators.forEach((n) => {
      const clean = n.trim();
      if (!clean || isAdminCollaboratorName(clean)) return;
      const key = canonicalPersonKey(clean);
      if (removedKeys.has(key)) return;
      if (!seen.has(key)) {
        seen.add(key);
        merged.unshift(clean);
      }
    });
    return merged;
  }, [cfg, customCollaborators]);

  const [darkMode, setDarkMode] = useState<boolean>(() =>
    loadStorage<boolean>('ct_theme_v1', false)
  );
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [activeAdminLabel, setActiveAdminLabel] = useState<string | null>(
    ADMIN_DIRECTORY[0].label
  );
  const [adminSimPersona, setAdminSimPersona] = useState<string>(() =>
    loadStorage<string>('ct_admin_sim_persona_v1', ADMIN_DIRECTORY[0].label)
  );

  const [activeCollaborator, setActiveCollaborator] = useState<string>(() => {
    const saved = loadStorage<string>('ct_active_collab_v1', '');
    const list = getCollaboratorList(cfg);
    if (saved && !isAdminCollaboratorName(saved)) {
      const canon = canonicalPersonKey(saved);
      const matched = list.find((c) => canonicalPersonKey(c) === canon);
      return matched || saved;
    }
    return list[0] || 'Rayssa';
  });

  const activeSimTesterName = isAdmin
    ? adminSimPersona || activeAdminLabel || ADMIN_DIRECTORY[0].label
    : activeCollaborator;
  const activeSimTesterRef = useRef<string>(activeSimTesterName);
  activeSimTesterRef.current = activeSimTesterName;
  const remoteChatsHydratedRef = useRef<boolean>(false);

  const [view, setView] = useState<AppView>('trainee');
  const [simRespondedCasesByPerson, setSimRespondedCasesByPerson] = useState<
    Record<string, PatientCase[]>
  >(() => loadStorage<Record<string, PatientCase[]>>('ct_sim_chats_by_person_v1', {}));
  const [patients, setPatients] = useState<PatientCase[]>(() => {
    const base = generatePatients(cfg);
    const savedChats = loadStorage<Record<string, PatientCase[]>>(
      'ct_sim_chats_by_person_v1',
      {}
    );
    const savedForTester =
      canonicalMapMergeAll(savedChats, activeSimTesterName, canonicalPersonKey, (acc, cur) =>
        mergePatientCaseLists(acc || [], cur)
      ) || [];
    return overlaySavedPatients(base, savedForTester);
  });
  const [consultations, setConsultations] = useState<ConsultationRow[]>(() =>
    generateConsultations(patients)
  );
  const [selectedId, setSelectedId] = useState<string>('geral0');
  const [deptFilter, setDeptFilter] = useState<string>('Chat geral');
  const [listTab, setListTab] = useState<AtendTabKey>('abertos');
  const [aiConfigured, setAiConfigured] = useState<boolean>(false);
  const [googleUser, setGoogleUser] = useState<GoogleAuthProfile | null>(null);
  const [googleAuthLoading, setGoogleAuthLoading] = useState<boolean>(false);
  const [googleAuthError, setGoogleAuthError] = useState<string | null>(null);
  const [googleModalOpen, setGoogleModalOpen] = useState<boolean>(false);
  const [adminMonitorOpen, setAdminMonitorOpen] = useState<boolean>(false);
  const adminAutoPromptedRef = useRef<boolean>(false);
  const initialAppVersionRef = useRef<string | null>(null);
  const [siteUpdateAvailable, setSiteUpdateAvailable] = useState<boolean>(false);
  const [checkingSiteUpdate, setCheckingSiteUpdate] = useState<boolean>(false);

  const [traineeByPerson, setTraineeByPerson] = useState<
    Record<string, TraineeProgressStore>
  >(() => {
    const savedMap = loadStorage<Record<string, TraineeProgressStore> | null>(
      'ct_trn_by_person_v2',
      null
    );
    if (savedMap) return savedMap;
    const base = createInitialTraineeByPerson(cfg);
    // Migrate legacy single progress if present
    const legacy = loadStorage<TraineeProgressStore | null>('ct_trn_v1', null);
    if (legacy) {
      const firstKey = getCollaboratorList(cfg)[0] || 'Rayssa';
      base[firstKey] = {
        ...EMPTY_TRAINEE_PROGRESS(),
        ...legacy,
      };
    }
    return base;
  });

  const [trilhaData, setTrilhaData] = useState<Record<string, TrilhaStore>>(() =>
    loadStorage<Record<string, TrilhaStore>>('ct_trilha_v1', {})
  );
  const [cronoRecords, setCronoRecords] = useState<Record<string, CronoRecord>>(() =>
    loadStorage<Record<string, CronoRecord>>('ct_crono_v1', {})
  );
  const [mentorshipComments, setMentorshipComments] = useState<
    Record<string, MentorshipComment[]>
  >(() => loadStorage<Record<string, MentorshipComment[]>>('ct_apad_v1', {}));
  const [mentorshipChats, setMentorshipChats] = useState<
    Record<string, MentorshipChatMsg[]>
  >(() => loadStorage<Record<string, MentorshipChatMsg[]>>('ct_mchat_v1', {}));
  const [reciclagemByPerson, setReciclagemByPerson] = useState<
    Record<string, ReciclagemPersonProgress>
  >(() => {
    const saved = loadStorage<Record<string, ReciclagemPersonProgress> | null>(
      'ct_reciclagem_v1',
      null
    );
    return saved || createInitialReciclagemByPerson(cfg);
  });

  const [voiceProfile, setVoiceProfile] = useState<AiVoiceProfile | null>(() =>
    loadStorage<AiVoiceProfile | null>('ct_ai_voice_profile_v1', null)
  );
  const [teamSubsectors, setTeamSubsectors] = useState<Record<string, string>>(() =>
    normalizeTeamSubsectorsMap(loadStorage<Record<string, string>>('ct_team_subs_v1', {}))
  );
  const [mentorsByPerson, setMentorsByPerson] = useState<Record<string, string>>(() =>
    loadStorage<Record<string, string>>('ct_apad_mentors_v1', {})
  );
  const [videoOverrides, setVideoOverrides] = useState<Record<string, EditableVideoScript>>({});
  const [sharedSceneAudios, setSharedSceneAudios] = useState<Record<string, string>>({});
  const [sharedVoiceProfile, setSharedVoiceProfile] = useState<AiVoiceProfile | null>(null);
  const [opsAccessOverrides, setOpsAccessOverrides] = useState<
    Record<string, 'unlocked' | 'locked'>
  >(() => loadStorage<Record<string, 'unlocked' | 'locked'>>('ct_ops_locks_v1', {}));
  const [reciclagemAccessOverrides, setReciclagemAccessOverrides] = useState<
    Record<string, 'unlocked' | 'locked'>
  >(() => loadStorage<Record<string, 'unlocked' | 'locked'>>('ct_rec_locks_v1', {}));
  const [recSimAccessOverrides, setRecSimAccessOverrides] = useState<
    Record<string, 'unlocked' | 'locked'>
  >(() => loadStorage<Record<string, 'unlocked' | 'locked'>>('ct_rec_sim_locks_v1', {}));
  const [simEvaluationsByPerson, setSimEvaluationsByPerson] = useState<
    Record<string, SimulationCaseEval[]>
  >(() => {
    const raw = loadStorage<Record<string, SimulationCaseEval[]>>('ct_sim_evals_v1', {});
    const cleaned: Record<string, SimulationCaseEval[]> = {};
    Object.entries(raw || {}).forEach(([person, list]) => {
      if (Array.isArray(list)) cleaned[person] = filterValidEvaluations(list);
    });
    return cleaned;
  });

  const handleUpdateVoiceProfile = useCallback((next: AiVoiceProfile | null) => {
    setVoiceProfile(next);
    saveStorage('ct_ai_voice_profile_v1', next);
  }, []);

  const [simResetAtByPerson, setSimResetAtByPerson] = useState<Record<string, number>>(() =>
    loadStorage<Record<string, number>>('ct_sim_reset_at_v1', {})
  );
  const simResetAtRef = useRef<Record<string, number>>(simResetAtByPerson);
  simResetAtRef.current = simResetAtByPerson;

  const activeCollaboratorRef = useRef<string>(activeCollaborator);
  activeCollaboratorRef.current = activeCollaborator;

  const hasVerifiedAdminPrivilege = Boolean(
    googleUser && auth.currentUser?.emailVerified && resolveAdminFromGoogle(googleUser)
  );
  const hasVerifiedAdminRef = useRef<boolean>(hasVerifiedAdminPrivilege);
  hasVerifiedAdminRef.current = hasVerifiedAdminPrivilege;

  const localSnapshotRef = useRef<SharedPortalContent>({});
  localSnapshotRef.current = {
    cfg,
    videoOverrides,
    sceneAudioUrls: sharedSceneAudios,
    sharedVoiceProfile,
    teamSubsectors,
    opsAccessOverrides,
    reciclagemAccessOverrides,
    recSimAccessOverrides,
    traineeByPerson,
    reciclagemByPerson,
    trilhaData,
    cronoRecords,
    mentorsByPerson,
    mentorshipComments,
    mentorshipChats,
    customCollaborators,
    simEvaluationsByPerson,
    simRespondedCasesByPerson,
    simResetAtByPerson,
  };

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 3400);
  }, []);

  const persistSharedContent = useCallback(
    async (
      patch: Partial<SharedPortalContent>,
      options?: { keepalive?: boolean; showErrorToast?: boolean }
    ) => {
      try {
        await fetch('/api/shared/content', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
          ...(options?.keepalive ? { keepalive: true } : {}),
        });
      } catch {
        // ignore offline local backup save failures cleanly
      }

      if (!isSignedInVerifiedUser()) return;

      const canWriteSettings = hasVerifiedAdminRef.current;
      try {
        if (
          canWriteSettings &&
          (patch.cfg !== undefined ||
            patch.videoOverrides !== undefined ||
            patch.sceneAudioUrls !== undefined ||
            patch.sharedVoiceProfile !== undefined ||
            patch.teamSubsectors !== undefined ||
            patch.opsAccessOverrides !== undefined ||
            patch.reciclagemAccessOverrides !== undefined ||
            patch.recSimAccessOverrides !== undefined ||
            patch.customCollaborators !== undefined)
        ) {
          await savePortalSettingsToFirestore(
            {
              ...(patch.cfg !== undefined ? { cfg: patch.cfg } : {}),
              ...(patch.videoOverrides !== undefined ? { videoOverrides: patch.videoOverrides } : {}),
              ...(patch.sceneAudioUrls !== undefined ? { sceneAudioUrls: patch.sceneAudioUrls } : {}),
              ...(patch.sharedVoiceProfile !== undefined
                ? { sharedVoiceProfile: patch.sharedVoiceProfile }
                : {}),
              ...(patch.teamSubsectors !== undefined ? { teamSubsectors: patch.teamSubsectors } : {}),
              ...(patch.opsAccessOverrides !== undefined
                ? { opsAccessOverrides: patch.opsAccessOverrides }
                : {}),
              ...(patch.reciclagemAccessOverrides !== undefined
                ? { reciclagemAccessOverrides: patch.reciclagemAccessOverrides }
                : {}),
              ...(patch.recSimAccessOverrides !== undefined
                ? { recSimAccessOverrides: patch.recSimAccessOverrides }
                : {}),
              ...(patch.customCollaborators !== undefined
                ? { customCollaborators: patch.customCollaborators }
                : {}),
            },
            true
          );
        }

        const perPersonPatches = new Map<string, Partial<FirestoreCollaboratorRecordDoc>>();
        const ensureEntry = (person: string) => {
          const k = person.trim();
          let cur = perPersonPatches.get(k);
          if (!cur) {
            cur = {};
            perPersonPatches.set(k, cur);
          }
          return cur;
        };

        Object.entries(patch.traineeByPerson || {}).forEach(([person, val]) => {
          ensureEntry(person).traineeProgress = val;
        });
        Object.entries(patch.reciclagemByPerson || {}).forEach(([person, val]) => {
          ensureEntry(person).reciclagemProgress = val;
        });
        Object.entries(patch.trilhaData || {}).forEach(([person, val]) => {
          ensureEntry(person).trilha = val;
        });
        Object.entries(patch.cronoRecords || {}).forEach(([person, val]) => {
          ensureEntry(person).crono = val;
        });
        Object.entries(patch.mentorsByPerson || {}).forEach(([person, val]) => {
          if (canWriteSettings) ensureEntry(person).mentorName = val;
        });
        Object.entries(patch.mentorshipComments || {}).forEach(([person, val]) => {
          ensureEntry(person).mentorshipComments = val;
        });
        Object.entries(patch.mentorshipChats || {}).forEach(([person, val]) => {
          ensureEntry(person).mentorshipChats = val;
        });
        Object.entries(patch.simEvaluationsByPerson || {}).forEach(([person, val]) => {
          ensureEntry(person).simEvaluations = val;
        });
        Object.entries(patch.simRespondedCasesByPerson || {}).forEach(([person, val]) => {
          ensureEntry(person).simRespondedCases = val;
        });

        for (const [person, personPatch] of perPersonPatches.entries()) {
          if (Object.keys(personPatch).length === 0) continue;
          await saveCollaboratorRecordToFirestore(
            person,
            personPatch,
            canWriteSettings,
            activeCollaboratorRef.current
          );
        }
      } catch (err) {
        console.error('Erro ao sincronizar com a nuvem:', err);
        if (options?.showErrorToast) {
          showToast('Salvo localmente e no servidor. Reconecte sua conta Google se a nuvem falhar.');
        }
      }
    },
    [showToast]
  );

  const [solDrawerForm, setSolDrawerForm] = useState<SolFormState | null>(null);
  const [crmNegPatientId, setCrmNegPatientId] = useState<string | null>(null);
  const [pendingCallPatient, setPendingCallPatient] = useState<PatientCase | null>(null);
  const [dialerState, setDialerState] = useState<{ open: boolean; patient: PatientCase | null }>({
    open: false,
    patient: null,
  });
  const [quickSim, setQuickSim] = useState<{
    open: boolean;
    deptKey?: string;
    patientId?: string;
  }>({ open: false });

  const [coachState, setCoachState] = useState<{
    active: boolean;
    steps: CoachStep[];
    index: number;
    doneMsg: string;
  }>({ active: false, steps: [], index: 0, doneMsg: '' });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    saveStorage('ct_theme_v1', darkMode);
  }, [darkMode]);

  useEffect(() => {
    document.title = `ClickCannabis · ${cfg.portalNome}`;
  }, [cfg.portalNome]);

  useEffect(() => {
    fetch('/api/ai/status')
      .then((r) => r.json())
      .then((d: { configured?: boolean }) => setAiConfigured(Boolean(d.configured)))
      .catch(() => setAiConfigured(false));
  }, []);

  const resolveDisplayKeyForCollaborator = useCallback((rawName: string): string => {
    const clean = rawName.trim();
    if (!clean) return 'Colaboradora';
    if (isAdminCollaboratorName(clean)) {
      const adm = ADMIN_DIRECTORY.find(
        (a) =>
          canonicalPersonKey(a.label) === canonicalPersonKey(clean) ||
          a.aliases.some((al) => canonicalPersonKey(clean).includes(al))
      );
      return adm?.label || clean;
    }
    const targetKey = canonicalPersonKey(clean);
    const match = collaboratorsRef.current.find((c) => canonicalPersonKey(c) === targetKey);
    return match || clean;
  }, []);

  const applyRemotePortalData = useCallback(
    (
      data: Partial<SharedPortalContent>,
      options?: { authoritative?: boolean; replaceCollaborators?: boolean }
    ) => {
      const isAuthoritative = Boolean(options?.authoritative);
      const replaceCollaborators = Boolean(options?.replaceCollaborators);
      const effectiveRemovedKeys = new Set(
        (data.cfg?.removedCollaborators || cfgRef.current.removedCollaborators || [])
          .map((n) => canonicalPersonKey(n))
          .filter(Boolean)
      );

      if (data.cfg) {
        const remoteCfg = data.cfg;
        const remoteOrdem = Array.isArray(remoteCfg.treinoOrdem)
          ? remoteCfg.treinoOrdem.filter((n) => !isAdminCollaboratorName(n))
          : null;
        const keepRemoteSubsetores =
          remoteCfg.subsetoresVersion === OFFICIAL_SUBSETORES_VERSION &&
          Array.isArray(remoteCfg.subsetores) &&
          remoteCfg.subsetores.length > 0;
        setCfg((prev) => {
          const mergedFilters =
            Array.isArray(remoteCfg.filtroDepartamentos) && remoteCfg.filtroDepartamentos.length
              ? remoteCfg.filtroDepartamentos.slice()
              : prev.filtroDepartamentos.slice();
          if (!mergedFilters.includes('Reciclagem · Casos Difíceis')) {
            mergedFilters.push('Reciclagem · Casos Difíceis');
          }
          const remoteRules = Array.isArray(remoteCfg.roteiroCustom)
            ? remoteCfg.roteiroCustom
            : null;
          const defaultRulesById = new Map(
            (DEFAULT_CONFIG.roteiroCustom || []).map((r) => [r.id, r])
          );
          const mergedRemoteRoteiro = !remoteRules
            ? DEFAULT_CONFIG.roteiroCustom
            : [
                ...(DEFAULT_CONFIG.roteiroCustom || []),
                ...remoteRules.filter((r) => !defaultRulesById.has(r.id)),
              ];
          const remoteEncaminhar = Array.isArray(remoteCfg.encaminharDepartamentos)
            ? remoteCfg.encaminharDepartamentos
            : [];
          const upgradedRemoteEncaminhar =
            remoteEncaminhar.length >= 20
              ? remoteEncaminhar
              : DEFAULT_CONFIG.encaminharDepartamentos.slice();
          const nextRemoved = Array.isArray(remoteCfg.removedCollaborators)
            ? Array.from(
                new Set(
                  remoteCfg.removedCollaborators
                    .map((n) => canonicalPersonKey(n))
                    .filter(Boolean)
                )
              )
            : prev.removedCollaborators || [];
          const nextCfg: PortalConfig = {
            ...prev,
            ...remoteCfg,
            filtroDepartamentos: mergedFilters,
            encaminharDepartamentos: upgradedRemoteEncaminhar,
            roteiroCustom: mergedRemoteRoteiro,
            subsetores: keepRemoteSubsetores ? remoteCfg.subsetores : DEFAULT_CONFIG.subsetores,
            subsetoresVersion: OFFICIAL_SUBSETORES_VERSION,
            treinoOrdem: remoteOrdem && remoteOrdem.length ? remoteOrdem : prev.treinoOrdem,
            removedCollaborators: nextRemoved,
            templates: { ...prev.templates, ...(remoteCfg.templates || {}) },
          };
          if (JSON.stringify(prev) === JSON.stringify(nextCfg)) return prev;
          saveStorage('ct_cfg_v1', nextCfg);
          return nextCfg;
        });
      }
      if (data.teamSubsectors) {
        const normalizedSubs = normalizeTeamSubsectorsMap(data.teamSubsectors);
        setTeamSubsectors((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(normalizedSubs)) return prev;
          saveStorage('ct_team_subs_v1', normalizedSubs);
          return normalizedSubs;
        });
      }
      if (data.videoOverrides) {
        const freshOverrides: Record<string, EditableVideoScript> = {};
        Object.entries(data.videoOverrides).forEach(([k, v]) => {
          if (v && v.version === OFFICIAL_VIDEO_VERSION) {
            freshOverrides[k] = v;
          }
        });
        setVideoOverrides((prev) =>
          JSON.stringify(prev) === JSON.stringify(freshOverrides) ? prev : freshOverrides
        );
      }
      if (data.sceneAudioUrls) {
        const nextUrls = data.sceneAudioUrls;
        setSharedSceneAudios((prev) =>
          JSON.stringify(prev) === JSON.stringify(nextUrls) ? prev : nextUrls
        );
      }
      if (data.sharedVoiceProfile !== undefined) {
        const nextVoice = data.sharedVoiceProfile;
        setSharedVoiceProfile((prev) =>
          JSON.stringify(prev) === JSON.stringify(nextVoice) ? prev : nextVoice
        );
      }
      if (data.opsAccessOverrides) {
        const nextOps = data.opsAccessOverrides;
        setOpsAccessOverrides((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(nextOps)) return prev;
          saveStorage('ct_ops_locks_v1', nextOps);
          return nextOps;
        });
      }
      if (data.reciclagemAccessOverrides) {
        const nextRec = data.reciclagemAccessOverrides;
        setReciclagemAccessOverrides((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(nextRec)) return prev;
          saveStorage('ct_rec_locks_v1', nextRec);
          return nextRec;
        });
      }
      if (data.recSimAccessOverrides) {
        const nextRecSim = data.recSimAccessOverrides;
        setRecSimAccessOverrides((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(nextRecSim)) return prev;
          saveStorage('ct_rec_sim_locks_v1', nextRecSim);
          return nextRecSim;
        });
      }
      if (Array.isArray(data.customCollaborators) && (replaceCollaborators || data.customCollaborators.length)) {
        const cleaned = data.customCollaborators.filter((n) => {
          const clean = String(n || '').trim();
          return clean && !isAdminCollaboratorName(clean) && !effectiveRemovedKeys.has(canonicalPersonKey(clean));
        });
        setCustomCollaborators((prev) => {
          let next: string[];
          if (replaceCollaborators) {
            const seen = new Set<string>();
            next = [];
            cleaned.forEach((n) => {
              const k = canonicalPersonKey(n);
              if (!seen.has(k)) {
                seen.add(k);
                next.push(n);
              }
            });
          } else {
            const seen = new Set(prev.map((x) => canonicalPersonKey(x)));
            next = prev.filter((x) => !effectiveRemovedKeys.has(canonicalPersonKey(x)));
            cleaned.forEach((n) => {
              const k = canonicalPersonKey(n);
              if (!seen.has(k)) {
                seen.add(k);
                next.push(n);
              }
            });
          }
          if (prev.length === next.length && prev.every((v, i) => v === next[i])) {
            return prev;
          }
          saveStorage('ct_custom_collabs_v1', next);
          return next;
        });
      }
      const nextResetAtMap: Record<string, number> = { ...simResetAtRef.current };
      Object.entries(data.simResetAtByPerson || {}).forEach(([person, ts]) => {
        const key = canonicalPersonKey(person);
        if (key && typeof ts === 'number' && ts > (nextResetAtMap[key] || 0)) {
          nextResetAtMap[key] = ts;
        }
      });
      Object.entries(data.traineeByPerson || {}).forEach(([person, val]) => {
        const key = canonicalPersonKey(person);
        if (key && typeof val?.simResetAt === 'number' && val.simResetAt > (nextResetAtMap[key] || 0)) {
          nextResetAtMap[key] = val.simResetAt;
        }
      });
      if (JSON.stringify(simResetAtRef.current) !== JSON.stringify(nextResetAtMap)) {
        simResetAtRef.current = nextResetAtMap;
        setSimResetAtByPerson(nextResetAtMap);
        saveStorage('ct_sim_reset_at_v1', nextResetAtMap);
      }

      if (data.traineeByPerson) {
        setTraineeByPerson((prev) => {
          const next = { ...prev };
          Object.entries(data.traineeByPerson || {}).forEach(([person, val]) => {
            if (!val) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            const existing =
              canonicalMapMergeAll(next, targetKey, canonicalPersonKey, (acc, cur) =>
                mergeTraineeProgress(acc, cur)
              ) || undefined;
            next[targetKey] = mergeTraineeProgress(existing, val);
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_trn_by_person_v2', next);
          return next;
        });
      }
      if (data.reciclagemByPerson) {
        setReciclagemByPerson((prev) => {
          const next = { ...prev };
          Object.entries(data.reciclagemByPerson || {}).forEach(([person, val]) => {
            if (!val) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            const existing = canonicalMapMergeAll(
              next,
              targetKey,
              canonicalPersonKey,
              (acc, cur) => mergeReciclagemProgress(acc, cur)
            );
            next[targetKey] = mergeReciclagemProgress(existing, val);
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_reciclagem_v1', next);
          return next;
        });
      }
      if (data.trilhaData) {
        setTrilhaData((prev) => {
          const next = { ...prev };
          Object.entries(data.trilhaData || {}).forEach(([person, val]) => {
            if (!val) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            const existing = canonicalMapMergeAll(
              next,
              targetKey,
              canonicalPersonKey,
              (acc, cur) => mergeTrilhaStore(acc, cur, ALL_TRILHA_ITEM_IDS)
            );
            next[targetKey] = mergeTrilhaStore(existing, val, ALL_TRILHA_ITEM_IDS);
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_trilha_v1', next);
          return next;
        });
      }
      if (data.cronoRecords) {
        setCronoRecords((prev) => {
          const next = { ...prev };
          Object.entries(data.cronoRecords || {}).forEach(([person, val]) => {
            if (!val) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            const merged = mergeCronoRecords(next[targetKey], val);
            if (merged) next[targetKey] = merged;
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_crono_v1', next);
          return next;
        });
      }
      if (data.mentorsByPerson) {
        setMentorsByPerson((prev) => {
          const next = { ...prev };
          Object.entries(data.mentorsByPerson || {}).forEach(([person, val]) => {
            if (val) next[resolveDisplayKeyForCollaborator(person)] = val;
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_apad_mentors_v1', next);
          return next;
        });
      }
      if (data.mentorshipComments) {
        setMentorshipComments((prev) => {
          const next = { ...prev };
          Object.entries(data.mentorshipComments || {}).forEach(([person, val]) => {
            if (!Array.isArray(val)) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            next[targetKey] = mergeMentorshipComments(next[targetKey] || [], val);
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_apad_v1', next);
          return next;
        });
      }
      if (data.mentorshipChats) {
        setMentorshipChats((prev) => {
          const next = { ...prev };
          Object.entries(data.mentorshipChats || {}).forEach(([person, val]) => {
            if (!Array.isArray(val)) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            next[targetKey] = mergeMentorshipChats(next[targetKey] || [], val);
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_mchat_v1', next);
          return next;
        });
      }
      if (data.simRespondedCasesByPerson) {
        const curTester = activeSimTesterRef.current;
        const curTesterKey = canonicalPersonKey(curTester);
        const curTesterResetAt = nextResetAtMap[curTesterKey] || 0;
        let matchedRemoteForCurTester: PatientCase[] | undefined;

        setSimRespondedCasesByPerson((prev) => {
          const next = { ...prev };
          Object.entries(data.simRespondedCasesByPerson || {}).forEach(([person, remoteList]) => {
            if (!Array.isArray(remoteList)) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            const personResetAt = nextResetAtMap[canonicalPersonKey(targetKey)] || 0;
            const cleanedRemote = remoteList.map((c) =>
              c?.typing ? { ...c, typing: false } : c
            );
            const existingLocal =
              canonicalMapMergeAll(next, targetKey, canonicalPersonKey, (acc, cur) =>
                mergeRespondedCaseLists(acc || [], cur, personResetAt)
              ) || [];
            const merged = mergeRespondedCaseLists(existingLocal, cleanedRemote, personResetAt);
            next[targetKey] = merged;
            if (targetKey === curTester || canonicalPersonKey(targetKey) === curTesterKey) {
              matchedRemoteForCurTester = merged;
            }
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_sim_chats_by_person_v1', next);
          return next;
        });

        if (Array.isArray(matchedRemoteForCurTester)) {
          const remoteForCurTester = matchedRemoteForCurTester;
          if (isAuthoritative) {
            remoteChatsHydratedRef.current = true;
            setPatients((prev) => {
              let nextPatients: PatientCase[];
              if (remoteForCurTester.length === 0) {
                const maxLocalTs = prev.reduce(
                  (mx, p) => (hasCaseProgress(p) ? Math.max(mx, getCaseLastActivityTs(p)) : mx),
                  0
                );
                const shouldClearLocal =
                  curTesterResetAt > 0 && (maxLocalTs === 0 || maxLocalTs < curTesterResetAt);
                nextPatients = shouldClearLocal ? generatePatients(cfgRef.current) : prev;
              } else {
                nextPatients = overlaySavedPatients(prev, remoteForCurTester);
              }
              lastSavedSimSigRef.current = buildPatientSaveSignature(
                nextPatients,
                curTester
              ).sig;
              return JSON.stringify(prev) === JSON.stringify(nextPatients) ? prev : nextPatients;
            });
          } else if (!remoteChatsHydratedRef.current && remoteForCurTester.length > 0) {
            remoteChatsHydratedRef.current = true;
            setPatients((prev) => {
              const nextPatients = overlaySavedPatients(prev, remoteForCurTester);
              lastSavedSimSigRef.current = buildPatientSaveSignature(
                nextPatients,
                curTester
              ).sig;
              return JSON.stringify(prev) === JSON.stringify(nextPatients) ? prev : nextPatients;
            });
          }
        }
      }
      if (data.simEvaluationsByPerson) {
        setSimEvaluationsByPerson((prev) => {
          const next = { ...prev };
          Object.entries(data.simEvaluationsByPerson || {}).forEach(([person, remoteList]) => {
            if (!Array.isArray(remoteList)) return;
            const targetKey = resolveDisplayKeyForCollaborator(person);
            const cleanRemote = filterValidEvaluations(remoteList);
            const localList = filterValidEvaluations(next[targetKey] || []);
            next[targetKey] = mergeSimEvaluations(localList, cleanRemote);
          });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_sim_evals_v1', next);
          return next;
        });
      }
    },
    [resolveDisplayKeyForCollaborator]
  );

  const applyFirestoreSettings = useCallback(
    (settings: Partial<FirestorePortalSettingsDoc>) => {
      applyRemotePortalData(
        {
          cfg: settings.cfg,
          videoOverrides: settings.videoOverrides,
          sceneAudioUrls: settings.sceneAudioUrls,
          sharedVoiceProfile: settings.sharedVoiceProfile,
          teamSubsectors: settings.teamSubsectors,
          opsAccessOverrides: settings.opsAccessOverrides,
          reciclagemAccessOverrides: settings.reciclagemAccessOverrides,
          recSimAccessOverrides: settings.recSimAccessOverrides,
          customCollaborators: settings.customCollaborators,
        },
        {
          authoritative: true,
          replaceCollaborators: Array.isArray(settings.customCollaborators),
        }
      );
    },
    [applyRemotePortalData]
  );

  const applyFirestoreCollaboratorDocs = useCallback(
    (docs: FirestoreCollaboratorRecordDoc[]) => {
      if (!docs.length) return;
      const traineePatch: Record<string, TraineeProgressStore> = {};
      const reciclagemPatch: Record<string, ReciclagemPersonProgress> = {};
      const trilhaPatch: Record<string, TrilhaStore> = {};
      const cronoPatch: Record<string, CronoRecord> = {};
      const mentorsPatch: Record<string, string> = {};
      const subsectorsPatch: Record<string, string> = {};
      const commentsPatch: Record<string, MentorshipComment[]> = {};
      const chatsPatch: Record<string, MentorshipChatMsg[]> = {};
      const evalsPatch: Record<string, SimulationCaseEval[]> = {};
      const casesPatch: Record<string, PatientCase[]> = {};
      const resetAtPatch: Record<string, number> = {};
      const discoveredCollabs: string[] = [];
      const removedKeys = new Set(
        (cfgRef.current.removedCollaborators || []).map((n) => canonicalPersonKey(n)).filter(Boolean)
      );

      docs.forEach((docItem) => {
        const displayKey = resolveDisplayKeyForCollaborator(docItem.personName || docItem.personId);
        const canonKey = canonicalPersonKey(displayKey);
        if (!isAdminCollaboratorName(displayKey) && !removedKeys.has(canonKey)) {
          discoveredCollabs.push(displayKey);
        }
        if (docItem.traineeProgress) {
          traineePatch[displayKey] = traineePatch[displayKey]
            ? mergeTraineeProgress(traineePatch[displayKey], docItem.traineeProgress)
            : docItem.traineeProgress;
          if (typeof docItem.traineeProgress.simResetAt === 'number' && docItem.traineeProgress.simResetAt > (resetAtPatch[canonKey] || 0)) {
            resetAtPatch[canonKey] = docItem.traineeProgress.simResetAt;
          }
        }
        if (docItem.reciclagemProgress) {
          reciclagemPatch[displayKey] = reciclagemPatch[displayKey]
            ? mergeReciclagemProgress(reciclagemPatch[displayKey], docItem.reciclagemProgress)
            : docItem.reciclagemProgress;
        }
        if (docItem.trilha) {
          trilhaPatch[displayKey] = trilhaPatch[displayKey]
            ? mergeTrilhaStore(trilhaPatch[displayKey], docItem.trilha, ALL_TRILHA_ITEM_IDS)
            : docItem.trilha;
        }
        if (docItem.crono) {
          const mergedCrono = mergeCronoRecords(cronoPatch[displayKey], docItem.crono);
          if (mergedCrono) cronoPatch[displayKey] = mergedCrono;
        }
        if (docItem.mentorName) mentorsPatch[displayKey] = docItem.mentorName;
        if (docItem.subsector) subsectorsPatch[canonKey] = docItem.subsector;
        if (Array.isArray(docItem.mentorshipComments)) {
          commentsPatch[displayKey] = mergeMentorshipComments(
            commentsPatch[displayKey] || [],
            docItem.mentorshipComments
          );
        }
        if (Array.isArray(docItem.mentorshipChats)) {
          chatsPatch[displayKey] = mergeMentorshipChats(
            chatsPatch[displayKey] || [],
            docItem.mentorshipChats
          );
        }
        if (Array.isArray(docItem.simEvaluations)) {
          evalsPatch[displayKey] = mergeSimEvaluations(
            evalsPatch[displayKey] || [],
            docItem.simEvaluations
          );
        }
        if (Array.isArray(docItem.simRespondedCases)) {
          const personResetAt = Math.max(
            resetAtPatch[canonKey] || 0,
            simResetAtRef.current[canonKey] || 0
          );
          casesPatch[displayKey] = mergeRespondedCaseLists(
            casesPatch[displayKey] || [],
            docItem.simRespondedCases,
            personResetAt
          );
        }
      });

      applyRemotePortalData(
        {
          ...(discoveredCollabs.length ? { customCollaborators: discoveredCollabs } : {}),
          ...(Object.keys(resetAtPatch).length ? { simResetAtByPerson: resetAtPatch } : {}),
          ...(Object.keys(traineePatch).length ? { traineeByPerson: traineePatch } : {}),
          ...(Object.keys(reciclagemPatch).length ? { reciclagemByPerson: reciclagemPatch } : {}),
          ...(Object.keys(trilhaPatch).length ? { trilhaData: trilhaPatch } : {}),
          ...(Object.keys(cronoPatch).length ? { cronoRecords: cronoPatch } : {}),
          ...(Object.keys(mentorsPatch).length ? { mentorsByPerson: mentorsPatch } : {}),
          ...(Object.keys(commentsPatch).length ? { mentorshipComments: commentsPatch } : {}),
          ...(Object.keys(chatsPatch).length ? { mentorshipChats: chatsPatch } : {}),
          ...(Object.keys(evalsPatch).length ? { simEvaluationsByPerson: evalsPatch } : {}),
          ...(Object.keys(casesPatch).length ? { simRespondedCasesByPerson: casesPatch } : {}),
        },
        { authoritative: true }
      );

      if (Object.keys(subsectorsPatch).length) {
        setTeamSubsectors((prev) => {
          const next = normalizeTeamSubsectorsMap({ ...prev, ...subsectorsPatch });
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          saveStorage('ct_team_subs_v1', next);
          return next;
        });
      }
    },
    [applyRemotePortalData, resolveDisplayKeyForCollaborator]
  );

  const refreshSharedContent = useCallback(async () => {
    try {
      const r = await fetch('/api/shared/content', { cache: 'no-store' });
      if (r.ok) {
        const data = (await r.json()) as SharedPortalContent;
        applyRemotePortalData(data);
      }
    } catch {
      // ignore offline refresh errors
    }

    if (isSignedInVerifiedUser()) {
      try {
        const { settings, records } = await fetchAllFirestoreSnapshot(hasVerifiedAdminRef.current);
        if (settings) applyFirestoreSettings(settings);
        if (records.length) applyFirestoreCollaboratorDocs(records);
      } catch {
        // ignore Firestore read error if local/server succeeded
      }
    }
  }, [applyFirestoreCollaboratorDocs, applyFirestoreSettings, applyRemotePortalData]);

  useEffect(() => {
    void refreshSharedContent();
  }, [refreshSharedContent]);

  useEffect(() => {
    if (!googleUser?.uid || !auth.currentUser?.emailVerified) return;
    const verifiedAdmin = Boolean(resolveAdminFromGoogle(googleUser));
    const adminLabel =
      resolveAdminFromGoogle(googleUser)?.label || googleUser.displayName || 'ADM';

    let active = true;
    let unsubFirestore: (() => void) | null = null;

    const startSync = async () => {
      if (verifiedAdmin) {
        await ensureAdminUserDoc(googleUser.uid, googleUser.email, adminLabel);
      }
      let serverContent: SharedPortalContent = {};
      try {
        const r = await fetch('/api/shared/content', { cache: 'no-store' });
        if (r.ok) {
          serverContent = (await r.json()) as SharedPortalContent;
          if (active) applyRemotePortalData(serverContent);
        }
      } catch {
        // ignore server fetch errors
      }
      if (!active) return;

      const curLocal = localSnapshotRef.current;
      const mergedTrilha: Record<string, TrilhaStore> = { ...(curLocal.trilhaData || {}) };
      Object.entries(serverContent.trilhaData || {}).forEach(([k, v]) => {
        mergedTrilha[k] = mergeTrilhaStore(mergedTrilha[k], v, ALL_TRILHA_ITEM_IDS);
      });
      const mergedTrainee: Record<string, TraineeProgressStore> = {
        ...(curLocal.traineeByPerson || {}),
      };
      Object.entries(serverContent.traineeByPerson || {}).forEach(([k, v]) => {
        mergedTrainee[k] = mergeTraineeProgress(mergedTrainee[k], v);
      });
      const mergedReciclagem: Record<string, ReciclagemPersonProgress> = {
        ...(curLocal.reciclagemByPerson || {}),
      };
      Object.entries(serverContent.reciclagemByPerson || {}).forEach(([k, v]) => {
        mergedReciclagem[k] = mergeReciclagemProgress(mergedReciclagem[k], v);
      });
      const mergedCases: Record<string, PatientCase[]> = {
        ...(curLocal.simRespondedCasesByPerson || {}),
      };
      Object.entries(serverContent.simRespondedCasesByPerson || {}).forEach(([k, v]) => {
        const resetAt = Math.max(
          simResetAtRef.current[canonicalPersonKey(k)] || 0,
          serverContent.simResetAtByPerson?.[canonicalPersonKey(k)] || 0
        );
        mergedCases[k] = mergePatientCaseLists(mergedCases[k] || [], v, resetAt);
      });
      const mergedEvals: Record<string, SimulationCaseEval[]> = {
        ...(curLocal.simEvaluationsByPerson || {}),
      };
      Object.entries(serverContent.simEvaluationsByPerson || {}).forEach(([k, v]) => {
        mergedEvals[k] = mergeSimEvaluations(mergedEvals[k] || [], v);
      });

      await migrateMissingLocalDataToFirestore({
        isAdminUser: verifiedAdmin,
        activeSelfName: activeCollaboratorRef.current,
        localSnapshot: {
          ...serverContent,
          ...curLocal,
          trilhaData: mergedTrilha,
          traineeByPerson: mergedTrainee,
          reciclagemByPerson: mergedReciclagem,
          simRespondedCasesByPerson: mergedCases,
          simEvaluationsByPerson: mergedEvals,
        },
      });
      if (!active) return;
      unsubFirestore = subscribeToPortalFirestore({
        uid: googleUser.uid,
        email: googleUser.email,
        isAdminUser: verifiedAdmin,
        onSettingsUpdate: applyFirestoreSettings,
        onCollaboratorDocsUpdate: applyFirestoreCollaboratorDocs,
      });
    };

    void startSync();

    return () => {
      active = false;
      unsubFirestore?.();
    };
  }, [
    googleUser?.uid,
    googleUser?.email,
    googleUser?.displayName,
    applyRemotePortalData,
    applyFirestoreSettings,
    applyFirestoreCollaboratorDocs,
  ]);

  const checkSiteUpdate = useCallback(
    async (silent = true) => {
      if (!silent) setCheckingSiteUpdate(true);
      try {
        const resp = await fetch('/api/app-version', { cache: 'no-store' });
        if (resp.ok) {
          const data = (await resp.json()) as { version?: string };
          if (data.version) {
            if (initialAppVersionRef.current === null) {
              initialAppVersionRef.current = data.version;
            } else if (data.version !== initialAppVersionRef.current) {
              setSiteUpdateAvailable(true);
              if (!silent) {
                window.location.reload();
                return;
              }
            }
          }
        }
        if (!silent) {
          await refreshSharedContent();
          showToast('Site e dados sincronizados com a versão mais recente.');
        }
      } catch {
        if (!silent) {
          await refreshSharedContent();
          showToast('Dados sincronizados.');
        }
      } finally {
        if (!silent) setCheckingSiteUpdate(false);
      }
    },
    [refreshSharedContent, showToast]
  );

  useEffect(() => {
    void checkSiteUpdate(true);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkSiteUpdate(true);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    const interval = window.setInterval(() => {
      void checkSiteUpdate(true);
    }, 15000);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(interval);
    };
  }, [checkSiteUpdate]);

  useEffect(() => {
    if (!isAdmin) return;
    const onFocus = () => {
      void refreshSharedContent();
    };
    window.addEventListener('focus', onFocus);
    const interval = window.setInterval(() => {
      void refreshSharedContent();
    }, 15000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(interval);
    };
  }, [isAdmin, refreshSharedContent]);

  const prevTesterRef = useRef<string>(activeSimTesterName);
  const patientsTesterRef = useRef<string>(activeSimTesterName);
  const lastSavedSimSigRef = useRef<string>('');
  const pendingSimSyncRef = useRef<Partial<SharedPortalContent> | null>(null);

  useEffect(() => {
    if (prevTesterRef.current === activeSimTesterName) return;
    if (pendingSimSyncRef.current) {
      const flushPatch = pendingSimSyncRef.current;
      pendingSimSyncRef.current = null;
      void persistSharedContent(flushPatch, { keepalive: true });
    }
    prevTesterRef.current = activeSimTesterName;
    patientsTesterRef.current = activeSimTesterName;
    lastSavedSimSigRef.current = '';
    const fresh = generatePatients(cfg);
    const savedForTester =
      canonicalMapMergeAll(
        simRespondedCasesByPerson,
        activeSimTesterName,
        canonicalPersonKey,
        (acc, cur) =>
          mergeRespondedCaseLists(
            acc || [],
            cur,
            simResetAtRef.current[canonicalPersonKey(activeSimTesterName)] || 0
          )
      ) || [];
    const nextPatients = overlaySavedPatients(fresh, savedForTester);
    lastSavedSimSigRef.current = buildPatientSaveSignature(nextPatients, activeSimTesterName).sig;
    setPatients(nextPatients);
    setConsultations(generateConsultations(nextPatients));
  }, [activeSimTesterName, cfg, simRespondedCasesByPerson, persistSharedContent]);

  useEffect(() => {
    if (patientsTesterRef.current !== activeSimTesterName) return;
    const { activeCases, sig } = buildPatientSaveSignature(patients, activeSimTesterName);
    if (!activeCases.length || sig === lastSavedSimSigRef.current) return;

    const nowTs = Date.now();
    const cleanedCases = activeCases.map((p) => ({
      ...(p.typing ? { ...p, typing: false } : p),
      updatedAt: p.updatedAt || nowTs,
    }));

    lastSavedSimSigRef.current = sig;
    setSimRespondedCasesByPerson((prev) => {
      const nextMap = { ...prev, [activeSimTesterName]: cleanedCases };
      saveStorage('ct_sim_chats_by_person_v1', nextMap);
      return nextMap;
    });

    const patch: Partial<SharedPortalContent> = {
      simRespondedCasesByPerson: { [activeSimTesterName]: cleanedCases },
    };
    pendingSimSyncRef.current = patch;
    const timer = window.setTimeout(() => {
      if (pendingSimSyncRef.current === patch) {
        pendingSimSyncRef.current = null;
      }
      void persistSharedContent(patch);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [patients, activeSimTesterName, persistSharedContent]);

  useEffect(() => {
    const flushPending = () => {
      if (!pendingSimSyncRef.current) return;
      const patch = pendingSimSyncRef.current;
      pendingSimSyncRef.current = null;
      void persistSharedContent(patch, { keepalive: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPending();
    };
    window.addEventListener('pagehide', flushPending);
    window.addEventListener('beforeunload', flushPending);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushPending);
      window.removeEventListener('beforeunload', flushPending);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [persistSharedContent]);

  const activeProgress: TraineeProgressStore =
    canonicalMapMergeAll(traineeByPerson, activeCollaborator, canonicalPersonKey, (acc, cur) =>
      mergeTraineeProgress(acc, cur)
    ) || EMPTY_TRAINEE_PROGRESS();

  const activeTrilha: TrilhaStore | undefined = canonicalMapMergeAll(
    trilhaData,
    activeCollaborator,
    canonicalPersonKey,
    (acc, cur) => mergeTrilhaStore(acc, cur, ALL_TRILHA_ITEM_IDS)
  );

  const traineeSummary = useMemo(
    () => computeTraineeSummary(activeProgress, activeTrilha),
    [activeProgress, activeTrilha]
  );

  const activeReciclagemStatus = useMemo(
    () =>
      computeReciclagemStatus(
        canonicalMapMergeAll(
          reciclagemByPerson,
          activeCollaborator,
          canonicalPersonKey,
          (acc, cur) => mergeReciclagemProgress(acc, cur)
        ) || EMPTY_RECICLAGEM_PROGRESS(activeCollaborator)
      ),
    [reciclagemByPerson, activeCollaborator]
  );

  const activeTraineeUnlocked = useMemo(() => {
    if (isAdmin) return true;
    const key = canonicalPersonKey(activeCollaborator);
    const manual = opsAccessOverrides[key];
    if (manual === 'locked') return false;
    if (manual === 'unlocked') return true;
    return (
      traineeSummary.trilhaPct >= 100 ||
      activeReciclagemStatus.examPassed ||
      activeReciclagemStatus.status === 'Aprovada' ||
      traineeSummary.completedStages === 4
    );
  }, [
    isAdmin,
    activeCollaborator,
    opsAccessOverrides,
    traineeSummary.trilhaPct,
    traineeSummary.completedStages,
    activeReciclagemStatus.examPassed,
    activeReciclagemStatus.status,
  ]);

  const activeReciclagemUnlocked = useMemo(() => {
    if (isAdmin) return true;
    const key = canonicalPersonKey(activeCollaborator);
    return reciclagemAccessOverrides[key] === 'unlocked';
  }, [isAdmin, activeCollaborator, reciclagemAccessOverrides]);

  const activeRecSimUnlocked = useMemo(() => {
    if (isAdmin) return true;
    const key = canonicalPersonKey(activeCollaborator);
    return recSimAccessOverrides[key] === 'unlocked';
  }, [isAdmin, activeCollaborator, recSimAccessOverrides]);

  const handleToggleReciclagemAccess = useCallback(
    (personName: string, nextUnlocked: boolean) => {
      const key = canonicalPersonKey(personName);
      setReciclagemAccessOverrides((prev) => {
        const next: Record<string, 'unlocked' | 'locked'> = {
          ...prev,
          [key]: nextUnlocked ? 'unlocked' : 'locked',
        };
        saveStorage('ct_rec_locks_v1', next);
        void persistSharedContent({ reciclagemAccessOverrides: next });
        return next;
      });
      showToast(
        nextUnlocked
          ? `Reciclagem (Veteranas) liberada para ${personName} pela Administração.`
          : `Reciclagem (Veteranas) travada com cadeado para ${personName}.`
      );
    },
    [persistSharedContent, showToast]
  );

  const handleToggleRecSimAccess = useCallback(
    (personName: string, nextUnlocked: boolean) => {
      const key = canonicalPersonKey(personName);
      setRecSimAccessOverrides((prev) => {
        const next: Record<string, 'unlocked' | 'locked'> = {
          ...prev,
          [key]: nextUnlocked ? 'unlocked' : 'locked',
        };
        saveStorage('ct_rec_sim_locks_v1', next);
        void persistSharedContent({ recSimAccessOverrides: next });
        return next;
      });
      showToast(
        nextUnlocked
          ? `Simulador de Reciclagem liberado para ${personName}.`
          : `Simulador de Reciclagem travado com cadeado para ${personName}.`
      );
    },
    [persistSharedContent, showToast]
  );

  const handleToggleOpsAccess = useCallback(
    (personName: string, nextUnlocked: boolean) => {
      const key = canonicalPersonKey(personName);
      setOpsAccessOverrides((prev) => {
        const next: Record<string, 'unlocked' | 'locked'> = {
          ...prev,
          [key]: nextUnlocked ? 'unlocked' : 'locked',
        };
        saveStorage('ct_ops_locks_v1', next);
        void persistSharedContent({ opsAccessOverrides: next });
        return next;
      });
      showToast(
        nextUnlocked
          ? `Treinamento Trainee liberado para ${personName} pela Administração.`
          : `Treinamento Trainee travado com cadeado para ${personName}.`
      );
    },
    [persistSharedContent, showToast]
  );

  const handleChangeCollaborator = useCallback(
    (name: string) => {
      setActiveCollaborator(name);
      saveStorage('ct_active_collab_v1', name);
      setTraineeByPerson((prev) => {
        if (prev[name]) return prev;
        const next = { ...prev, [name]: EMPTY_TRAINEE_PROGRESS() };
        saveStorage('ct_trn_by_person_v2', next);
        return next;
      });
      showToast(`Colaboradora ativa: ${name}`);
    },
    [showToast]
  );

  const collaboratorsRef = useRef(collaborators);
  collaboratorsRef.current = collaborators;

  const handleAddCollaborator = useCallback(
    (
      rawName: string,
      options?: { subsector?: string; switchActive?: boolean }
    ) => {
      const clean = rawName.trim();
      if (!clean || isAdminCollaboratorName(clean)) return;
      const targetKey = canonicalPersonKey(clean);
      const currentList = collaboratorsRef.current;
      const existing = currentList.find((c) => canonicalPersonKey(c) === targetKey);
      const targetName = existing || clean;

      const curCfg = cfgRef.current;
      const prevRemoved = curCfg.removedCollaborators || [];
      if (prevRemoved.some((r) => canonicalPersonKey(r) === targetKey)) {
        const nextRemoved = prevRemoved.filter((r) => canonicalPersonKey(r) !== targetKey);
        const nextCfg: PortalConfig = {
          ...curCfg,
          removedCollaborators: nextRemoved,
          treinoOrdem: curCfg.treinoOrdem.some((n) => canonicalPersonKey(n) === targetKey)
            ? curCfg.treinoOrdem
            : [targetName, ...curCfg.treinoOrdem],
        };
        setCfg(nextCfg);
        saveStorage('ct_cfg_v1', nextCfg);
        void persistSharedContent({ cfg: nextCfg });
      }

      if (!existing) {
        setCustomCollaborators((prev) => {
          const next = [
            clean,
            ...prev.filter((x) => canonicalPersonKey(x) !== targetKey),
          ];
          saveStorage('ct_custom_collabs_v1', next);
          void persistSharedContent({ customCollaborators: next });
          return next;
        });
      }

      if (options?.subsector?.trim()) {
        const subVal = options.subsector.trim();
        setTeamSubsectors((prev) => {
          const next = normalizeTeamSubsectorsMap({ ...prev, [targetKey]: subVal });
          saveStorage('ct_team_subs_v1', next);
          void persistSharedContent({ teamSubsectors: next });
          return next;
        });
        if (isSignedInVerifiedUser() && hasVerifiedAdminRef.current) {
          void saveCollaboratorRecordToFirestore(targetName, { subsector: subVal }, true);
        }
      }

      if (options?.switchActive !== false) {
        setActiveCollaborator(targetName);
        saveStorage('ct_active_collab_v1', targetName);
      }

      setTraineeByPerson((prev) => {
        if (prev[targetName]) return prev;
        const fresh = EMPTY_TRAINEE_PROGRESS();
        const next = { ...prev, [targetName]: fresh };
        saveStorage('ct_trn_by_person_v2', next);
        void persistSharedContent({ traineeByPerson: { [targetName]: fresh } });
        return next;
      });
      setReciclagemByPerson((prev) => {
        if (prev[targetName]) return prev;
        const freshRec = EMPTY_RECICLAGEM_PROGRESS(targetName);
        const next = { ...prev, [targetName]: freshRec };
        saveStorage('ct_reciclagem_v1', next);
        void persistSharedContent({ reciclagemByPerson: { [targetName]: freshRec } });
        return next;
      });
      showToast(
        options?.switchActive === false
          ? `Colaboradora ${targetName} incluída na equipe!`
          : `Acesso vinculado a ${targetName}.`
      );
    },
    [persistSharedContent, showToast]
  );

  const handleRemoveCollaborator = useCallback(
    (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      const targetKey = canonicalPersonKey(clean);
      const remaining = collaboratorsRef.current.filter(
        (c) => canonicalPersonKey(c) !== targetKey
      );

      setCustomCollaborators((prev) => {
        const next = prev.filter((x) => canonicalPersonKey(x) !== targetKey);
        saveStorage('ct_custom_collabs_v1', next);
        void persistSharedContent({ customCollaborators: next });
        return next;
      });

      const curCfg = cfgRef.current;
      const nextRemoved = Array.from(
        new Set([...(curCfg.removedCollaborators || []).map((r) => canonicalPersonKey(r)), targetKey])
      ).filter(Boolean);
      const nextOrdem = curCfg.treinoOrdem.filter((n) => canonicalPersonKey(n) !== targetKey);
      const nextCfg: PortalConfig = {
        ...curCfg,
        removedCollaborators: nextRemoved,
        treinoOrdem: nextOrdem,
      };
      setCfg(nextCfg);
      saveStorage('ct_cfg_v1', nextCfg);
      void persistSharedContent({ cfg: nextCfg });

      if (canonicalPersonKey(activeCollaboratorRef.current) === targetKey) {
        const fallback = remaining[0] || 'Colaboradora';
        setActiveCollaborator(fallback);
        saveStorage('ct_active_collab_v1', fallback);
      }

      showToast(`Colaboradora ${clean} removida da equipe.`);
    },
    [persistSharedContent, showToast]
  );

  const handleAddCollaboratorRef = useRef(handleAddCollaborator);
  handleAddCollaboratorRef.current = handleAddCollaborator;
  const refreshSharedContentRef = useRef(refreshSharedContent);
  refreshSharedContentRef.current = refreshSharedContent;

  useEffect(() => {
    const unsubscribe = initGoogleAuth(
      (profile) => {
        setGoogleUser(profile);
        setGoogleAuthError(null);
        setGoogleModalOpen(false);
        const adminAccount = resolveAdminFromGoogle(profile);
        if (adminAccount) {
          setIsAdmin(true);
          setActiveAdminLabel(adminAccount.label);
          setAdminSimPersona(adminAccount.label);
          saveStorage('ct_admin_sim_persona_v1', adminAccount.label);
          void refreshSharedContentRef.current();
          if (!adminAutoPromptedRef.current) {
            adminAutoPromptedRef.current = true;
            setAdminMonitorOpen(true);
          }
          return;
        }
        adminAutoPromptedRef.current = false;
        setIsAdmin(false);
        setActiveAdminLabel(null);
        const matched = resolveCollaboratorFromGoogle(profile, collaboratorsRef.current);
        handleAddCollaboratorRef.current(matched);
      },
      () => {
        setGoogleUser(null);
        let dismissed = false;
        try {
          dismissed = sessionStorage.getItem('ct_google_gate_dismissed') === '1';
        } catch {
          dismissed = false;
        }
        if (!dismissed) {
          setGoogleModalOpen(true);
        }
      }
    );
    return unsubscribe;
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    setGoogleAuthLoading(true);
    setGoogleAuthError(null);
    try {
      const { profile } = await signInWithGoogle();
      setGoogleUser(profile);
      setGoogleModalOpen(false);
      try {
        sessionStorage.setItem('ct_google_gate_dismissed', '1');
      } catch {
        // ignore storage restrictions
      }
      const adminAccount = resolveAdminFromGoogle(profile);
      if (adminAccount) {
        setIsAdmin(true);
        setActiveAdminLabel(adminAccount.label);
        setAdminSimPersona(adminAccount.label);
        saveStorage('ct_admin_sim_persona_v1', adminAccount.label);
        adminAutoPromptedRef.current = true;
        void refreshSharedContent();
        setAdminMonitorOpen(true);
        showToast(`ADM conectada via Google: ${adminAccount.label}`);
        return;
      }
      setIsAdmin(false);
      setActiveAdminLabel(null);
      const matched = resolveCollaboratorFromGoogle(profile, collaboratorsRef.current);
      handleAddCollaborator(matched);
      showToast(`Acesso Google conectado: ${profile.displayName} (${matched})`);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      const rawMsg = (err as { message?: string })?.message || '';
      const isReferrerBlocked =
        rawMsg.includes('requests-from-referer') ||
        rawMsg.includes('API_KEY_HTTP_REFERRER_BLOCKED');
      const message =
        code === 'auth/not-configured'
          ? rawMsg ||
            'Configure a chave FIREBASE_API_KEY em Settings > Secrets para ativar o acesso com o Google.'
          : code === 'auth/invalid-api-key' ||
              code === 'auth/api-key-not-valid.-please-pass-a-valid-api-key.' ||
              rawMsg.includes('API_KEY_INVALID')
            ? 'A chave FIREBASE_API_KEY em Settings > Secrets está inválida ou revogada. Atualize com uma chave Web API Key válida (começando com AIza...) ou clique em "Continuar sem conta Google" abaixo.'
            : isReferrerBlocked
              ? 'A chave do Google Cloud bloqueou este endereço (restrição de referenciador HTTP). Adicione *.run.app/* e *.firebaseapp.com/* nas restrições da chave.'
              : code === 'auth/popup-blocked'
                ? 'Pop-up bloqueado pelo navegador. Permita pop-ups para acessar com o Google.'
                : code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request'
                  ? 'Login com Google cancelado antes da conclusão.'
                  : code === 'auth/unauthorized-domain'
                    ? `Domínio (${window.location.hostname}) não autorizado no Firebase Authentication.`
                    : code === 'auth/operation-not-allowed'
                      ? 'Provedor Google não habilitado no Firebase Authentication.'
                      : code === 'auth/network-request-failed'
                        ? 'Falha de conexão com o servidor de autenticação Google. Tente novamente.'
                        : `Não foi possível concluir o acesso com o Google${code ? ` (${code})` : ''}. Você pode continuar normalmente clicando no botão abaixo.`;
      setGoogleAuthError(message);
      setGoogleModalOpen(true);
      showToast(message);
    } finally {
      setGoogleAuthLoading(false);
    }
  }, [handleAddCollaborator, showToast]);

  const handleGoogleSignOut = useCallback(async () => {
    try {
      await signOutGoogle();
      setGoogleUser(null);
      setIsAdmin(false);
      setActiveAdminLabel(ADMIN_DIRECTORY[0].label);
      showToast('Conta Google desconectada.');
    } catch {
      showToast('Erro ao desconectar a conta Google.');
    }
  }, [showToast]);

  const handleDismissGoogleModal = useCallback(() => {
    setGoogleModalOpen(false);
    setGoogleAuthError(null);
    try {
      sessionStorage.setItem('ct_google_gate_dismissed', '1');
    } catch {
      // ignore storage restrictions
    }
  }, []);

  const handleSelectView = (nextView: AppView) => {
    if (nextView === 'administracao' && !isAdmin) {
      setView('trainee');
      return;
    }
    setView(nextView);
  };

  const handleResetSim = useCallback(
    (targetPersonArg?: string) => {
      const targetPerson =
        typeof targetPersonArg === 'string' && targetPersonArg.trim()
          ? resolveDisplayKeyForCollaborator(targetPersonArg)
          : activeSimTesterName;
      const canonKey = canonicalPersonKey(targetPerson);
      const resetNow = Date.now();

      const nextResetMap = { ...simResetAtRef.current, [canonKey]: resetNow };
      simResetAtRef.current = nextResetMap;
      setSimResetAtByPerson(nextResetMap);
      saveStorage('ct_sim_reset_at_v1', nextResetMap);

      setSimRespondedCasesByPerson((prev) => {
        const nextMap = { ...prev, [targetPerson]: [] };
        saveStorage('ct_sim_chats_by_person_v1', nextMap);
        return nextMap;
      });

      let updatedTraineeSnapshot: TraineeProgressStore | undefined;
      setTraineeByPerson((prev) => {
        const cur =
          canonicalMapMergeAll(prev, targetPerson, canonicalPersonKey, (acc, item) =>
            mergeTraineeProgress(acc, item)
          ) || EMPTY_TRAINEE_PROGRESS();
        updatedTraineeSnapshot = { ...cur, simResetAt: resetNow };
        const nextMap = { ...prev, [targetPerson]: updatedTraineeSnapshot };
        saveStorage('ct_trn_by_person_v2', nextMap);
        return nextMap;
      });

      if (pendingSimSyncRef.current) {
        pendingSimSyncRef.current = null;
      }

      void persistSharedContent(
        {
          simRespondedCasesByPerson: { [targetPerson]: [] },
          simResetAtByPerson: { [canonKey]: resetNow },
          ...(updatedTraineeSnapshot
            ? { traineeByPerson: { [targetPerson]: updatedTraineeSnapshot } }
            : {}),
        },
        { keepalive: true }
      );

      if (targetPerson === activeSimTesterName) {
        const freshPatients = generatePatients(cfg);
        lastSavedSimSigRef.current = `${targetPerson}::`;
        setPatients(freshPatients);
        setConsultations(generateConsultations(freshPatients));
        setListTab('abertos');
        const keepDept =
          deptFilter && deptFilter !== 'Todos'
            ? freshPatients.find((p) => deptKey(p.dept) === deptKey(deptFilter))
            : null;
        if (keepDept) {
          setSelectedId(keepDept.id);
        } else {
          setDeptFilter('Chat geral');
          setSelectedId('geral0');
        }
      }
      showToast(`Simulações de ${targetPerson} resetadas — chats voltaram ao início.`);
    },
    [
      activeSimTesterName,
      cfg,
      deptFilter,
      persistSharedContent,
      resolveDisplayKeyForCollaborator,
      showToast,
    ]
  );

  const handleResetSinglePatient = useCallback(
    (patientId: string) => {
      const freshPatients = generatePatients(cfg);
      const freshMatch = freshPatients.find((p) => p.id === patientId);
      setSimRespondedCasesByPerson((prev) => {
        const cur = prev[activeSimTesterName] || [];
        const filtered = cur.filter((p) => p.id !== patientId);
        const nextMap = { ...prev, [activeSimTesterName]: filtered };
        saveStorage('ct_sim_chats_by_person_v1', nextMap);
        void persistSharedContent({
          simRespondedCasesByPerson: { [activeSimTesterName]: filtered },
        });
        return nextMap;
      });
      setPatients((prev) =>
        prev.map((p) => {
          if (p.id !== patientId) return p;
          if (freshMatch) return freshMatch;
          const resetAtend: PatientCase['atend'] =
            p.status === 'Aguardando agendamento' || p.status === 'Pendente'
              ? 'Em Atendimento'
              : p.atend === 'Resolvido' || p.atend === 'Fechado'
                ? 'Em Atendimento'
                : p.atend;
          return {
            ...p,
            opCount: 0,
            typing: false,
            ev: 0,
            fase: 'agendado',
            scriptIdx: undefined,
            manualScheduled: undefined,
            atend: resetAtend,
            notas: [],
            msgs: p.msgs.slice(0, 1),
          };
        })
      );
      if (freshMatch) {
        setConsultations((prev) => {
          const freshCons = generateConsultations(freshPatients);
          const freshRow = freshCons.find((c) => c.id === patientId);
          if (!freshRow) return prev;
          return prev.map((c) => (c.id === patientId ? freshRow : c));
        });
      }
      showToast('Chat da simulação resetado para o início.');
    },
    [activeSimTesterName, cfg, persistSharedContent, showToast]
  );

  const handleClearSimEvaluations = useCallback(
    (personName: string) => {
      setSimEvaluationsByPerson((prev) => {
        const nextMap = { ...prev, [personName]: [] };
        saveStorage('ct_sim_evals_v1', nextMap);
        void persistSharedContent({ simEvaluationsByPerson: { [personName]: [] } });
        return nextMap;
      });
      showToast(`Notas de simulação de ${personName} foram limpas.`);
    },
    [persistSharedContent, showToast]
  );

  const handleUpdateConfig = (nextCfg: PortalConfig) => {
    const countChanged = nextCfg.pacientesSimulados !== cfg.pacientesSimulados;
    setCfg(nextCfg);
    saveStorage('ct_cfg_v1', nextCfg);
    void persistSharedContent({ cfg: nextCfg });
    if (countChanged) {
      const fresh = generatePatients(nextCfg);
      setPatients(fresh);
      setConsultations(generateConsultations(fresh));
    }
  };

  const handleUpdateTraineeProgress = useCallback(
    (next: TraineeProgressStore) => {
      setTraineeByPerson((prev) => {
        const updated = { ...prev, [activeCollaborator]: next };
        saveStorage('ct_trn_by_person_v2', updated);
        return updated;
      });
      void persistSharedContent({ traineeByPerson: { [activeCollaborator]: next } });
    },
    [activeCollaborator, persistSharedContent]
  );

  const handleSignalPractice = useCallback(
    (signalId: string) => {
      setTraineeByPerson((prev) => {
        const cur = prev[activeCollaborator] || EMPTY_TRAINEE_PROGRESS();
        if (cur.simSignals[signalId] && cur.prac[signalId]) return prev;
        const updatedPerson: TraineeProgressStore = {
          ...cur,
          simSignals: { ...cur.simSignals, [signalId]: true },
          prac: { ...cur.prac, [signalId]: true },
        };
        const nextMap = { ...prev, [activeCollaborator]: updatedPerson };
        saveStorage('ct_trn_by_person_v2', nextMap);
        void persistSharedContent({ traineeByPerson: { [activeCollaborator]: updatedPerson } });
        return nextMap;
      });
    },
    [activeCollaborator, persistSharedContent]
  );

  const handleCaseEvaluated = useCallback(
    (approved: boolean) => {
      const targetPerson = activeSimTesterName;
      setTraineeByPerson((prev) => {
        const cur = prev[targetPerson] || EMPTY_TRAINEE_PROGRESS();
        const updatedPerson: TraineeProgressStore = {
          ...cur,
          aiCasesEvaluated: (cur.aiCasesEvaluated || 0) + 1,
          aiCasesApproved: (cur.aiCasesApproved || 0) + (approved ? 1 : 0),
        };
        const nextMap = { ...prev, [targetPerson]: updatedPerson };
        saveStorage('ct_trn_by_person_v2', nextMap);
        void persistSharedContent({ traineeByPerson: { [targetPerson]: updatedPerson } });
        return nextMap;
      });
    },
    [activeSimTesterName, persistSharedContent]
  );

  const handleSaveSimulationEval = useCallback(
    (evalResult: SimulationCaseEval) => {
      const person = evalResult.testerName || activeSimTesterName;
      setSimEvaluationsByPerson((prev) => {
        const cur = prev[person] || [];
        const nextList = [...cur, evalResult].slice(-50);
        const nextMap = { ...prev, [person]: nextList };
        saveStorage('ct_sim_evals_v1', nextMap);
        void persistSharedContent({ simEvaluationsByPerson: { [person]: nextList } });
        return nextMap;
      });
    },
    [activeSimTesterName, persistSharedContent]
  );

  const handleOpenQuickSim = useCallback(
    (deptKeyArg?: string, patientIdArg?: string) => {
      const targetHard =
        deptKeyArg === 'reciclagem_hard' ||
        String(patientIdArg || '').startsWith('reciclagem_hard');
      if (targetHard && !activeRecSimUnlocked) {
        showToast(
          'O Simulador de Reciclagem está bloqueado com cadeado. Libere o cadeado pela Administração para praticar.'
        );
        return;
      }
      setQuickSim({ open: true, deptKey: deptKeyArg || 'geral', patientId: patientIdArg });
    },
    [activeRecSimUnlocked, showToast]
  );

  const handleLaunchPractice = (deptKeyArg?: string, patientIdArg?: string) => {
    const targetHard =
      deptKeyArg === 'reciclagem_hard' ||
      String(patientIdArg || '').startsWith('reciclagem_hard');
    if (targetHard && !activeRecSimUnlocked) {
      showToast(
        'O Simulador de Reciclagem está bloqueado com cadeado. Libere o cadeado pela Administração para praticar.'
      );
      return;
    }
    if (patientIdArg) {
      const target = patients.find((p) => p.id === patientIdArg);
      if (target) {
        setDeptFilter(target.dept);
        setSelectedId(target.id);
        setListTab(ATEND_TAB[target.atend]);
        setView('simulacao');
        return;
      }
    }
    if (deptKeyArg) {
      const match = TRAIN_DEPTS.find((d) => d.key === deptKeyArg);
      if (match) {
        setDeptFilter(match.nome);
        const firstInDept = patients.find((p) => p.key === deptKeyArg);
        if (firstInDept) {
          setSelectedId(firstInDept.id);
          setListTab(ATEND_TAB[firstInDept.atend]);
        }
      }
    }
    setView('simulacao');
  };

  const handleStartTour = (tourKey: string) => {
    const freshPatients = generatePatients(cfg);
    setPatients(freshPatients);
    setConsultations(generateConsultations(freshPatients));
    setDeptFilter('Chat geral');
    setListTab('abertos');

    const tour = buildTourSteps(tourKey, freshPatients);
    if (!tour) return;

    setSelectedId(tour.initialPatientId);
    setView('simulacao');
    setCoachState({
      active: true,
      steps: tour.steps,
      index: 0,
      doneMsg: tour.doneMsg,
    });
  };

  const handleAdvanceCoach = useCallback(() => {
    setCoachState((prev) => {
      if (!prev.active) return prev;
      const nextIdx = prev.index + 1;
      if (nextIdx >= prev.steps.length) {
        if (prev.doneMsg) showToast(prev.doneMsg);
        return { active: false, steps: [], index: 0, doneMsg: '' };
      }
      return { ...prev, index: nextIdx };
    });
  }, [showToast]);

  const handleCoachSignal = useCallback(
    (sigName: string) => {
      if (!coachState.active) return;
      const cur = coachState.steps[coachState.index];
      if (cur?.sig === sigName) {
        handleAdvanceCoach();
      }
    },
    [coachState, handleAdvanceCoach]
  );

  const handleOpenPatientFromOutside = (patientId: string) => {
    const p = patients.find((x) => x.id === patientId);
    if (!p) return;
    if (p.key === 'reciclagem_hard' && !activeRecSimUnlocked) {
      showToast(
        'O Simulador de Reciclagem está bloqueado com cadeado. Libere o cadeado pela Administração para praticar.'
      );
      return;
    }
    setSelectedId(patientId);
    setListTab(ATEND_TAB[p.atend]);
    if (
      deptKey(deptFilter) !== 'todos' &&
      deptKey(deptFilter) !== deptKey(p.dept)
    ) {
      setDeptFilter('Todos');
    }
    setView('simulacao');
  };

  const handleOpenSolModal = (patientId: string | null, mode: 'new' | 'edit') => {
    if (mode === 'edit' && patientId) {
      const p = patients.find((x) => x.id === patientId);
      if (!p || !p.sol) return;
      setSolDrawerForm({
        mode: 'edit',
        pid: p.id,
        motivo: p.sol.tipo,
        medico: p.sol.medico,
        urg: p.sol.urg,
        receita: p.sol.receita || '',
        obs: p.sol.obs || '',
        anexos: p.sol.anexos.slice(),
      });
      return;
    }

    const p = patientId ? patients.find((x) => x.id === patientId) : undefined;
    setSolDrawerForm({
      mode: 'new',
      pid: p ? p.id : '',
      motivo: p?.sc.tipo || '',
      medico: p ? p.medico : '',
      urg: false,
      receita: '',
      obs: '',
      anexos: [],
    });
  };

  const handleSaveSolicitation = (form: SolFormState) => {
    setPatients((prev) =>
      prev.map((p) => {
        if (p.id !== form.pid) return p;
        if (form.mode === 'new') {
          return {
            ...p,
            sol: {
              tipo: form.motivo,
              medico: form.medico,
              urg: form.urg,
              receita: form.receita,
              obs: form.obs,
              anexos: form.anexos.slice(),
              st: 'pendente',
              h: ['Solicitação criada'],
            },
            msgs: [
              ...p.msgs,
              {
                id: `sol_${Date.now()}`,
                from: 'evt',
                text: `Solicitação criada: ${form.motivo} · ${form.medico}`,
                t: nowTime(),
              },
            ],
          };
        }

        const existing = p.sol!;
        const history = [...existing.h];
        const extraMsgs = [...p.msgs];
        if (existing.tipo !== form.motivo) {
          history.push(`Motivo alterado: ${existing.tipo} → ${form.motivo}`);
          extraMsgs.push({
            id: `sol_t_${Date.now()}`,
            from: 'evt',
            text: `Motivo alterado: ${existing.tipo} → ${form.motivo}`,
            t: nowTime(),
          });
        }
        if (existing.medico !== form.medico) {
          history.push(`Médico alterado: ${existing.medico} → ${form.medico}`);
        }
        if (existing.urg !== form.urg) {
          history.push(form.urg ? 'Marcada como urgente' : 'Urgência removida');
        }
        if (existing.obs !== form.obs) {
          history.push('Observações editadas');
        }
        return {
          ...p,
          msgs: extraMsgs,
          sol: {
            ...existing,
            tipo: form.motivo,
            medico: form.medico,
            urg: form.urg,
            receita: form.receita,
            obs: form.obs,
            anexos: form.anexos.slice(),
            h: history,
          },
        };
      })
    );

    setSolDrawerForm(null);
    if (form.mode === 'new') {
      handleSignalPractice('d3_2');
      showToast('Solicitação criada em Pendente.');
    } else {
      showToast('Solicitação atualizada.');
    }
  };

  const handleMoveSolStatus = (patientId: string, nextSt: SolStatus) => {
    setPatients((prev) =>
      prev.map((p) => {
        if (p.id !== patientId || !p.sol || p.sol.st === nextSt) return p;
        const msg = `Solicitação: ${SOL_LABEL[p.sol.st]} → ${SOL_LABEL[nextSt]}`;
        showToast(msg);
        if (nextSt === 'concluido') {
          handleSignalPractice('d3_0');
        }
        return {
          ...p,
          sol: {
            ...p.sol,
            st: nextSt,
            h: [...p.sol.h, SOL_LABEL[nextSt]],
          },
          msgs: [
            ...p.msgs,
            { id: `solm_${Date.now()}`, from: 'evt', text: msg, t: nowTime() },
          ],
        };
      })
    );
  };

  const chatTargets = useMemo(
    () =>
      patients
        .filter((p) => !p.isMed)
        .map((p) => ({
          id: p.id,
          nome: p.nome,
          proc: p.proc,
          dept: p.dept,
          medico: p.medico,
          data: p.data,
          hora: p.hora,
        })),
    [patients]
  );

  const handleSyncConsultationFromPatient = useCallback(
    (
      patientId: string,
      patch: {
        dateKey?: string;
        dataBr?: string;
        hora?: string;
        medico?: string;
        status?: string;
        nome?: string;
        proc?: string;
        tipo?: string;
      }
    ) => {
      setConsultations((prev) => {
        const matched = prev.some(
          (r) =>
            r.pid === patientId ||
            `consult_${r.id}` === patientId ||
            (patch.proc && r.proc === patch.proc)
        );
        if (matched) {
          return prev.map((r) =>
            r.pid === patientId ||
            `consult_${r.id}` === patientId ||
            (patch.proc && r.proc === patch.proc)
              ? { ...r, ...patch, pid: patientId }
              : r
          );
        }
        if (patch.dataBr && patch.hora && patch.medico) {
          const newRow: ConsultationRow = {
            id: `c_sync_${patientId}_${Date.now()}`,
            pid: patientId,
            nome: patch.nome || 'Paciente',
            proc: patch.proc || `#${Date.now().toString().slice(-6)}`,
            medico: patch.medico,
            dateKey: patch.dateKey || patch.dataBr.split('/').reverse().join('-'),
            dataBr: patch.dataBr,
            hora: patch.hora,
            tipo: patch.tipo || 'Primeira consulta',
            status: patch.status || 'Aguardando consulta',
            anamnese: false,
          };
          return [newRow, ...prev];
        }
        return prev;
      });
    },
    []
  );

  const handleForwardToChat = useCallback(
    (patientId: string, text: string, label: string, openChat?: boolean) => {
      const target = patients.find((p) => p.id === patientId);
      setPatients((prev) =>
        prev.map((p) =>
          p.id !== patientId
            ? p
            : {
                ...p,
                opCount: p.opCount + 1,
                msgs: [
                  ...p.msgs,
                  {
                    id: `fwd_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                    from: 'op',
                    label,
                    text,
                    t: nowTime(),
                    ts: Date.now(),
                  },
                ],
              }
        )
      );
      showToast(`${label} encaminhado no chat${target ? ` de ${target.first}` : ''}.`);
      if (openChat) {
        handleOpenPatientFromOutside(patientId);
      }
    },
    [patients, showToast]
  );

  const ensurePatientForConsultationRow = useCallback(
    (row: ConsultationRow): string => {
      if (row.pid && patients.some((p) => p.id === row.pid)) {
        return row.pid;
      }
      const existingByProc = patients.find(
        (p) => !p.isMed && (p.id === `consult_${row.id}` || p.proc === row.proc)
      );
      if (existingByProc) {
        if (row.pid !== existingByProc.id) {
          setConsultations((prev) =>
            prev.map((r) => (r.id === row.id ? { ...r, pid: existingByProc.id } : r))
          );
        }
        return existingByProc.id;
      }

      const newId = `consult_${row.id}`;
      const numSeed = Number(row.proc.replace(/\D/g, '')) || 501;
      const first = row.nome.split(' ')[0] || row.nome;
      const cleanProc = row.proc.replace('#', '').toLowerCase() || '00501';
      const emailSlug = row.nome
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '');
      const isPipelineUnscheduled =
        row.status === 'Aguardando agendamento' || row.id.startsWith('pipe_aguard_');
      const statusLower = row.status.toLowerCase();
      const crmStatus: PatientCase['crm'] = isPipelineUnscheduled
        ? 'Aguardando Agendamento'
        : statusLower.includes('não realizada')
          ? 'Consulta Não Aconteceu'
          : statusLower.includes('aguardando')
            ? 'Aguardando Consulta'
            : 'Consulta Realizada';

      const fallbackDoctor = row.medico || MEDS[numSeed % MEDS.length];
      const synthesized: PatientCase = {
        id: newId,
        key: isPipelineUnscheduled ? 'agendamento' : 'confirmacao',
        dept: isPipelineUnscheduled ? 'Agendamento' : 'Confirmação',
        k: numSeed,
        first,
        nome: row.nome,
        proc: row.proc,
        tel: `(00) 9${String(9000 + (numSeed % 999)).padStart(4, '0')}-${String(numSeed).slice(-4).padStart(4, '0')}`,
        medico: fallbackDoctor,
        link: `https://sala.clickcannabis.com/consulta/${cleanProc}`,
        email: `${emailSlug || 'paciente'}@exemplo-ficticio.com`,
        hora: isPipelineUnscheduled ? 'Sem agendamento' : row.hora,
        data: isPipelineUnscheduled ? 'Aguardando agendamento' : row.dataBr.replaceAll('/', '-'),
        tipo: row.tipo.includes('Primeira') ? 'Primeira consulta' : 'Recorrência',
        origem: 'WhatsApp',
        nivel: 'Trainee',
        critico: false,
        status: isPipelineUnscheduled ? 'Aguardando agendamento' : row.status,
        paymentStatus: isPipelineUnscheduled ? 'Paga' : undefined,
        pipeline: 'Consulta Médica',
        crm: crmStatus,
        atend: isPipelineUnscheduled ? 'Aberto Pelo Clico' : 'Em Atendimento',
        fase: isPipelineUnscheduled ? 'agendado' : 'confirmacao',
        ev: 0,
        sc: isPipelineUnscheduled
          ? {
              tipo: row.tipo,
              desc: `Lead do Pipeline (Aguardando Agendamento) ${row.proc}: pagamento confirmado (${row.dataBr}), porém o paciente ainda NÃO agendou a consulta. Entre em contato para agendar (Nome completo, E-mail e CPF).`,
              first: `Oi! Fiz o pagamento da consulta, mas ainda não consegui escolher um dia e horário para agendar.`,
              replies: [
                'Quero agendar ainda para hoje na parte da tarde, tem horário disponível? Meu CPF é 119.014.439-57.',
                'Certo, quando estiver confirmado para hoje você me avisa aqui para eu seguir com a anamnese?',
              ],
            }
          : {
              tipo: row.tipo,
              desc: `Atendimento vinculado à consulta ${row.proc} (${row.dataBr} às ${row.hora}) com ${fallbackDoctor}.`,
              first: `Olá! Gostaria de verificar informações sobre minha consulta das ${row.hora} com ${fallbackDoctor}.`,
              replies: [
                'Tudo certo por aqui, obrigado(a) pelo retorno!',
                'Perfeito, já recebi as informações da minha consulta.',
              ],
            },
        msgs: isPipelineUnscheduled
          ? [
              {
                id: `synth_evt_${Date.now()}`,
                from: 'evt',
                text: `Pipeline · Aguardando Agendamento (${row.dataBr}) · Pagamento aprovado. Paciente ainda não possui consulta agendada — entre em contato para realizar o agendamento.`,
                t: nowTime(),
              },
            ]
          : [
              {
                id: `synth_sys_${Date.now()}`,
                from: 'sys',
                text: `Olá, ${first}! Sua consulta (${row.proc}) com ${fallbackDoctor} está registrada para ${row.dataBr} às ${row.hora}.`,
                t: '07:00',
              },
              {
                id: `synth_pac_${Date.now() + 1}`,
                from: 'pac',
                text: `Bom dia! Quero confirmar / tirar uma dúvida sobre minha consulta (${row.proc}).`,
                t: row.hora,
              },
            ],
        notas: [],
        opCount: 0,
        typing: false,
        unread: false,
        hist: isPipelineUnscheduled && row.tipo.includes('Primeira')
          ? {
              consultas: [],
              entregas: [],
            }
          : {
              consultas: [
                {
                  num: `#${280100 + (numSeed % 900)}`,
                  data: '18/09/2026',
                  tipo: 'Primeira consulta',
                  medico: fallbackDoctor,
                  obs: 'Consulta anterior concluída e registrada em prontuário.',
                },
              ],
              entregas: [
                {
                  pedido: `#PED-${2040 + (numSeed % 300)}`,
                  data: '22/09/2026',
                  itens: 'cbdMD Tincture CBD Full Spectrum 200mg',
                  status: 'Entregue',
                },
              ],
            },
        medMsgs: [],
      };

      setPatients((prev) => [synthesized, ...prev]);
      setConsultations((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, pid: newId } : r))
      );
      return newId;
    },
    [patients]
  );

  const handleUpdateConsultation = useCallback(
    (
      rowId: string,
      patch: Partial<ConsultationRow>,
      opts?: {
        evtText?: string;
        markPractice?: string;
        chatMessage?: { patientId: string; text: string; label: string };
      }
    ) => {
      const targetRow = consultations.find((r) => r.id === rowId);
      const chatMsg = opts?.chatMessage;
      const matchedPatient = targetRow
        ? patients.find(
            (p) =>
              p.id === targetRow.pid ||
              p.id === `consult_${targetRow.id}` ||
              p.proc === targetRow.proc
          )
        : undefined;
      const resolvedLinkedPid =
        targetRow?.pid ||
        matchedPatient?.id ||
        (targetRow && (patch.hora || patch.dataBr || patch.status)
          ? ensurePatientForConsultationRow(targetRow)
          : null) ||
        chatMsg?.patientId ||
        null;

      setConsultations((prev) =>
        prev.map((r) =>
          r.id === rowId
            ? { ...r, ...patch, pid: r.pid || resolvedLinkedPid }
            : r
        )
      );

      if (resolvedLinkedPid || chatMsg) {
        const nextScheduled = Boolean(patch.hora || patch.dataBr || patch.status === 'Reagendada' || patch.status === 'Aguardando consulta');
        const nextCrmStage =
          patch.status === 'Confirmada'
            ? 'Aguardando Consulta'
            : patch.status === 'Realizada'
              ? 'Consulta Realizada'
              : patch.status === 'Cancelada' || patch.status === 'Faltou'
                ? 'Consulta Não Aconteceu'
                : nextScheduled
                  ? 'Agendamento Feito'
                  : undefined;

        setPatients((prev) =>
          prev.map((p) => {
            const isLinked = Boolean(resolvedLinkedPid && p.id === resolvedLinkedPid);
            const isChatTarget = Boolean(chatMsg && p.id === chatMsg.patientId);
            if (!isLinked && !isChatTarget) return p;

            const extraMsgs = [...p.msgs];
            if (isLinked && opts?.evtText) {
              extraMsgs.push({
                id: `cevt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                from: 'evt',
                text: opts.evtText,
                t: nowTime(),
                ts: Date.now(),
              });
            }
            if (isChatTarget && chatMsg) {
              extraMsgs.push({
                id: `cmsg_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                from: 'op',
                label: chatMsg.label,
                text: chatMsg.text,
                t: nowTime(),
                ts: Date.now(),
              });
            }

            return {
              ...p,
              data: isLinked && patch.dataBr ? patch.dataBr.replaceAll('/', '-') : p.data,
              hora: isLinked && patch.hora ? patch.hora : p.hora,
              medico: isLinked && patch.medico ? patch.medico : p.medico,
              status: isLinked && patch.status ? patch.status : p.status,
              manualScheduled: isLinked && nextScheduled ? true : p.manualScheduled,
              pipeline: isLinked && nextCrmStage ? 'Consulta Médica' : p.pipeline,
              crm: isLinked && nextCrmStage ? nextCrmStage : p.crm,
              opCount: isChatTarget ? p.opCount + 1 : p.opCount,
              msgs: extraMsgs,
            };
          })
        );
      }

      if (opts?.markPractice) {
        handleSignalPractice(opts.markPractice);
      }
    },
    [consultations, patients, ensurePatientForConsultationRow, handleSignalPractice]
  );

  const handleRequestCall = useCallback((patient: PatientCase) => {
    setPendingCallPatient(patient);
  }, []);

  const handleConfirmCall = useCallback(
    (patient: PatientCase) => {
      setPendingCallPatient(null);
      setDialerState({ open: true, patient });
      showToast(`Ligando para ${patient.nome} (${patient.tel})...`);
    },
    [showToast]
  );

  const handleLogCallResult = useCallback(
    (patient: PatientCase, outcome: 'Atendeu' | 'Sem resposta', durationSecs: number) => {
      const mm = Math.floor(durationSecs / 60);
      const ss = durationSecs % 60;
      const durLabel = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
      const noteText =
        outcome === 'Atendeu'
          ? `Ligação atendida (${durLabel}) para ${patient.tel}`
          : `Tentativa de ligação sem resposta (${patient.tel})`;

      setPatients((prev) =>
        prev.map((p) =>
          p.id !== patient.id
            ? p
            : {
                ...p,
                notas: [
                  ...p.notas,
                  { id: `call_${Date.now()}`, tipo: 'Nota', text: noteText, t: nowTime() },
                ],
                msgs: [
                  ...p.msgs,
                  { id: `callevt_${Date.now()}`, from: 'evt', text: noteText, t: nowTime() },
                ],
              }
        )
      );
      showToast(`${outcome}: ${noteText}`);
    },
    [showToast]
  );

  const handleUpdateConsultationStatusByPatient = useCallback(
    (patientId: string, nextStatus: string) => {
      setPatients((prev) =>
        prev.map((p) =>
          p.id !== patientId
            ? p
            : {
                ...p,
                status: nextStatus,
                msgs: [
                  ...p.msgs,
                  {
                    id: `conf_st_${Date.now()}`,
                    from: 'evt',
                    text: `Status da consulta atualizado para "${nextStatus}"`,
                    t: nowTime(),
                    ts: Date.now(),
                  },
                ],
              }
        )
      );
      handleSyncConsultationFromPatient(patientId, { status: nextStatus });
    },
    [handleSyncConsultationFromPatient]
  );

  const handleChangeMemberSubsector = useCallback(
    (memberName: string, nextSubsector: string) => {
      const canonKey = canonicalPersonKey(memberName);
      setTeamSubsectors((prev) => {
        const updated = normalizeTeamSubsectorsMap({ ...prev, [canonKey]: nextSubsector });
        saveStorage('ct_team_subs_v1', updated);
        void persistSharedContent({ teamSubsectors: updated });
        return updated;
      });
      if (isSignedInVerifiedUser() && hasVerifiedAdminRef.current) {
        void saveCollaboratorRecordToFirestore(memberName, { subsector: nextSubsector }, true);
      }
    },
    [persistSharedContent]
  );

  return (
    <div className="min-h-screen flex flex-col md:grid md:grid-cols-[248px_minmax(0,1fr)]">
      <Sidebar
        currentView={view}
        onSelectView={handleSelectView}
        portalName={cfg.portalNome}
        portalSub={cfg.portalSub}
        isAdmin={isAdmin}
        activeAdminLabel={activeAdminLabel}
        onSelectAdminLabel={(label) => {
          setActiveAdminLabel(label);
          setAdminSimPersona(label);
          saveStorage('ct_admin_sim_persona_v1', label);
          showToast(`ADM ativa: ${label}`);
        }}
        onToggleRole={() => {
          setIsAdmin((prev) => {
            const next = !prev;
            if (!next && view === 'administracao') setView('trainee');
            if (next) {
              const admLabel = activeAdminLabel || ADMIN_DIRECTORY[0].label;
              if (!activeAdminLabel) {
                setActiveAdminLabel(admLabel);
              }
              setAdminSimPersona(admLabel);
              saveStorage('ct_admin_sim_persona_v1', admLabel);
              void refreshSharedContent();
              setAdminMonitorOpen(true);
            } else {
              setAdminMonitorOpen(false);
            }
            showToast(
              next
                ? `Modo ADM ativado (${activeAdminLabel || ADMIN_DIRECTORY[0].label}).`
                : 'Modo Trainee ativado.'
            );
            return next;
          });
        }}
        traineeUnlocked={activeTraineeUnlocked}
        reciclagemUnlocked={activeReciclagemUnlocked}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode((d) => !d)}
        traineeName={activeCollaborator}
        collaborators={collaborators}
        onChangeTraineeName={handleChangeCollaborator}
        googleUser={googleUser}
        googleAuthLoading={googleAuthLoading}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleGoogleSignOut}
      />

      <div className="min-w-0 flex flex-col">
        <TopEnterpriseBar
          activeCollaborator={activeCollaborator}
          collaborators={collaborators}
          onChangeCollaborator={handleChangeCollaborator}
          onAddCollaborator={handleAddCollaborator}
          summary={traineeSummary}
          onOpenQuickSim={() => handleOpenQuickSim()}
          onGoView={handleSelectView}
          googleUser={googleUser}
          googleAuthLoading={googleAuthLoading}
          onGoogleSignIn={handleGoogleSignIn}
          onGoogleSignOut={handleGoogleSignOut}
          isAdmin={isAdmin}
          activeAdminLabel={activeAdminLabel}
          adminSimPersona={activeSimTesterName}
          onChangeAdminSimPersona={(name) => {
            setAdminSimPersona(name);
            saveStorage('ct_admin_sim_persona_v1', name);
            showToast(`Simuladores configurados para testar como: ${name}`);
          }}
          adminChoices={ADMIN_DIRECTORY.map((a) => a.label)}
          onOpenAdminMonitor={() => {
            void refreshSharedContent();
            setAdminMonitorOpen(true);
          }}
          siteUpdateAvailable={siteUpdateAvailable}
          checkingSiteUpdate={checkingSiteUpdate}
          onRefreshSite={() => {
            void checkSiteUpdate(false);
          }}
          onReloadSite={() => {
            window.location.reload();
          }}
        />

        <main className="min-w-0 flex-1 p-4 md:p-6 lg:p-7 overflow-x-hidden">
          {view === 'trainee' &&
            (!activeTraineeUnlocked ? (
              <section className="max-w-[780px] mx-auto rounded-2xl border border-amber-500/40 bg-[var(--surface)] p-6 md:p-8 space-y-5 shadow-xs">
                <div className="flex items-start gap-4">
                  <div className="h-12 w-12 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300 grid place-items-center shrink-0">
                    <Lock className="h-6 w-6" />
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-300">
                      Treinamento Trainee protegido com cadeado · {activeCollaborator}
                    </span>
                    <h1 className="text-xl md:text-2xl font-bold text-[var(--ink)]">
                      Conclua o Treinamento ou a Reciclagem para desbloquear
                    </h1>
                    <p className="text-sm text-[var(--muted)] leading-relaxed">
                      Apenas a área de <strong>Treinamento Trainee (provas e certificação)</strong> fica
                      bloqueada com cadeado até concluir a <strong>Trilha de Integração (100%)</strong> ou
                      ser aprovada na <strong>Reciclagem (85%+)</strong>, ou mediante liberação da ADM
                      (Stephanye/Smary, Andréia, Iris ou Kat). As <strong>simulações e operações</strong>{' '}
                      (Solicitações, Confirmação, Consultas e CRM) estão sempre liberadas!
                    </p>
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-[var(--accent)]">
                        Trilha de Integração
                      </span>
                      <span className="font-mono-num text-xs font-bold text-[var(--ink)]">
                        {traineeSummary.trilhaPct}%
                      </span>
                    </div>
                    <p className="text-xs text-[var(--muted)]">
                      Conclua todas as etapas da trilha para liberar o Treinamento Trainee.
                    </p>
                    <button
                      type="button"
                      onClick={() => setView('trilha')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
                    >
                      <Award className="h-3.5 w-3.5" />
                      Ir para Trilha de Integração
                    </button>
                  </div>

                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-[var(--accent)] inline-flex items-center gap-1.5">
                        {!activeReciclagemUnlocked && (
                          <Lock className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        )}
                        Reciclagem (Veteranas)
                      </span>
                      <span className="font-mono-num text-xs font-bold text-[var(--ink)]">
                        {activeReciclagemUnlocked ? activeReciclagemStatus.status : 'Bloqueado (ADM)'}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--muted)]">
                      {activeReciclagemUnlocked
                        ? `Checklist: ${activeReciclagemStatus.checklistDone}/${activeReciclagemStatus.checklistTotal} · Prova mín. 85%`
                        : 'Liberado exclusivamente pela Administração para a colaboradora selecionada.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setView('reciclagem')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)] whitespace-nowrap"
                    >
                      {activeReciclagemUnlocked ? (
                        <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
                      ) : (
                        <Lock className="h-3.5 w-3.5 text-amber-500" />
                      )}
                      {activeReciclagemUnlocked ? 'Ir para Reciclagem' : 'Ver cadeado Reciclagem'}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--line)]">
                  <button
                    type="button"
                    onClick={() => setView('simulacao')}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                  >
                    Ir para Simulador de IA (Livre)
                  </button>
                  <button
                    type="button"
                    onClick={() => setView('consultas')}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                  >
                    Ir para Consultas (Livre)
                  </button>
                </div>
              </section>
            ) : (
              <TraineeView
                cfg={cfg}
                progress={activeProgress}
                allProgressByPerson={traineeByPerson}
                collaborators={collaborators}
                trilhaData={trilhaData}
                reciclagemByPerson={reciclagemByPerson}
                opsAccessOverrides={opsAccessOverrides}
                onToggleOpsAccess={handleToggleOpsAccess}
                activeCollaborator={activeCollaborator}
                googleLinked={Boolean(googleUser)}
                onChangeCollaborator={handleChangeCollaborator}
                onAddCollaborator={(name) =>
                  handleAddCollaborator(name, { switchActive: !isAdmin })
                }
                onRemoveCollaborator={handleRemoveCollaborator}
                onUpdateProgress={handleUpdateTraineeProgress}
                isAdmin={isAdmin}
                onLaunchPractice={handleLaunchPractice}
                onOpenQuickSim={handleOpenQuickSim}
                onGoView={handleSelectView}
                onToast={showToast}
              />
            ))}

          {view === 'reciclagem' &&
            (!activeReciclagemUnlocked ? (
              <section className="max-w-[780px] mx-auto rounded-2xl border border-amber-500/40 bg-[var(--surface)] p-6 md:p-8 space-y-5 shadow-xs">
                <div className="flex items-start gap-4">
                  <div className="h-12 w-12 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300 grid place-items-center shrink-0">
                    <Lock className="h-6 w-6" />
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-300">
                      Reciclagem (Veteranas) protegida com cadeado · {activeCollaborator}
                    </span>
                    <h1 className="text-xl md:text-2xl font-bold text-[var(--ink)]">
                      Acesso liberado exclusivamente pela Administração
                    </h1>
                    <p className="text-sm text-[var(--muted)] leading-relaxed">
                      A aba <strong>Reciclagem (Veteranas)</strong> permanece bloqueada com cadeado
                      até que a <strong>Administração</strong> (Stephanye/Smary, Andréia, Iris ou
                      Kat) faça a liberação individual para o seu perfil. Enquanto isso, todas as
                      aulas dos subsetores, a trilha e o simulador estão disponíveis normalmente.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--line)]">
                  <button
                    type="button"
                    onClick={() => setView('subsetores')}
                    className="rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] px-3.5 py-2 text-xs font-semibold hover:brightness-105"
                  >
                    Passo a Passo Subsetores
                  </button>
                  <button
                    type="button"
                    onClick={() => setView('trilha')}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                  >
                    Ir para Trilha de Integração
                  </button>
                  <button
                    type="button"
                    onClick={() => setView('simulacao')}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2 text-xs font-semibold hover:border-[var(--accent)]"
                  >
                    Ir para Simulador de IA (Livre)
                  </button>
                </div>
              </section>
            ) : (
              <ReciclagemView
                cfg={cfg}
                collaborators={collaborators}
                activeCollaborator={activeCollaborator}
                onChangeCollaborator={handleChangeCollaborator}
                reciclagemByPerson={reciclagemByPerson}
                onUpdateReciclagem={(person, next) => {
                  setReciclagemByPerson((prev) => {
                    const updated = { ...prev, [person]: next };
                    saveStorage('ct_reciclagem_v1', updated);
                    return updated;
                  });
                  void persistSharedContent({ reciclagemByPerson: { [person]: next } });
                }}
                reciclagemAccessOverrides={reciclagemAccessOverrides}
                onToggleReciclagemAccess={handleToggleReciclagemAccess}
                recSimUnlocked={activeRecSimUnlocked}
                onToggleRecSimAccess={handleToggleRecSimAccess}
                isAdmin={isAdmin}
                onOpenQuickSim={handleOpenQuickSim}
                onGoView={handleSelectView}
                onToast={showToast}
              />
            ))}

          {view === 'simulacao' && (
            <SimulatorView
              cfg={cfg}
              patients={patients}
              setPatients={setPatients}
              selectedId={selectedId}
              setSelectedId={setSelectedId}
              deptFilter={deptFilter}
              setDeptFilter={setDeptFilter}
              listTab={listTab}
              setListTab={setListTab}
              aiConfigured={aiConfigured}
              isAdmin={isAdmin}
              activeOperatorName={activeSimTesterName}
              reciclagemUnlocked={activeRecSimUnlocked}
              onResetSim={() => handleResetSim()}
              onResetSingleSim={handleResetSinglePatient}
              onGoView={handleSelectView}
              onOpenSolModal={(pid, mode) => handleOpenSolModal(pid, mode)}
              onSignalPractice={handleSignalPractice}
              onSyncConsultation={handleSyncConsultationFromPatient}
              onCaseEvaluated={handleCaseEvaluated}
              onEvaluateSimulation={handleSaveSimulationEval}
              onStartCall={handleRequestCall}
              onCoachSignal={handleCoachSignal}
              onToast={showToast}
            />
          )}

          {view === 'subsetores' && (
            <SubsectorsView
              cfg={cfg}
              aiConfigured={aiConfigured}
              speakerName={activeCollaborator}
              voiceProfile={voiceProfile}
              sharedVoiceProfile={sharedVoiceProfile}
              videoOverrides={videoOverrides}
              sharedSceneAudios={sharedSceneAudios}
              onUpdateVoiceProfile={handleUpdateVoiceProfile}
              onStartTour={handleStartTour}
              onOpenQuickSim={handleOpenQuickSim}
              onToast={showToast}
            />
          )}

          {view === 'solicitacoes' && (
            <SolicitationsView
              patients={patients}
              onOpenModal={handleOpenSolModal}
              onMoveStatus={handleMoveSolStatus}
              onOpenChat={handleOpenPatientFromOutside}
              onOpenQuickSim={handleOpenQuickSim}
            />
          )}

          {view === 'confirmacao' && (
            <ConfirmationBoardView
              patients={patients}
              consultations={consultations}
              onStartCall={handleRequestCall}
              onOpenPatientChat={handleOpenPatientFromOutside}
              onOpenNegotiation={(pid) => setCrmNegPatientId(pid)}
              onForwardToChat={(pid, text, label) => handleForwardToChat(pid, text, label, false)}
              onUpdateConsultationStatus={handleUpdateConsultationStatusByPatient}
              onToast={showToast}
            />
          )}

          {view === 'consultas' && (
            <ConsultationsView
              rows={consultations}
              chatTargets={chatTargets}
              onUpdateRow={handleUpdateConsultation}
              onForwardToChat={handleForwardToChat}
              onStartConfirmTour={() => handleStartTour('confirmacao')}
              onAccessChat={(pid) => {
                handleOpenPatientFromOutside(pid);
                showToast('Chat do paciente aberto.');
              }}
              onAccessChatRow={(row) => {
                const pid = ensurePatientForConsultationRow(row);
                const existing = patients.find((x) => x.id === pid);
                const isPipeUnscheduled =
                  row.status === 'Aguardando agendamento' || row.id.startsWith('pipe_aguard_');
                setDeptFilter(
                  existing ? existing.dept : isPipeUnscheduled ? 'Agendamento' : 'Confirmação'
                );
                setSelectedId(pid);
                setListTab(existing ? ATEND_TAB[existing.atend] : 'abertos');
                setView('simulacao');
                showToast(`Chat de ${row.nome} aberto no ClickChat.`);
              }}
              onOpenNegotiation={(row) => {
                const pid = ensurePatientForConsultationRow(row);
                setCrmNegPatientId(pid);
              }}
              onForwardRowRecipe={(row, text, label) => {
                const pid = ensurePatientForConsultationRow(row);
                setPatients((prev) =>
                  prev.map((p) =>
                    p.id !== pid
                      ? p
                      : {
                          ...p,
                          opCount: p.opCount + 1,
                          msgs: [
                            ...p.msgs,
                            {
                              id: `fwd_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                              from: 'op',
                              label,
                              text,
                              t: nowTime(),
                              ts: Date.now(),
                            },
                          ],
                        }
                  )
                );
                showToast(`${label} encaminhado no chat de ${row.nome.split(' ')[0]}.`);
              }}
              onGoView={handleSelectView}
              onOpenQuickSim={handleOpenQuickSim}
              operatorName={
                isAdmin
                  ? activeAdminLabel || googleUser?.displayName || 'Stephanye Mary'
                  : activeCollaborator || googleUser?.displayName || 'Stephanye Mary'
              }
              onToast={showToast}
            />
          )}

          {view === 'reagendar' && (
            <ReagendarView
              patients={patients}
              consultations={consultations}
              onOpenPatientChat={handleOpenPatientFromOutside}
              onOpenNegotiation={(pid) => setCrmNegPatientId(pid)}
              onStartCall={handleRequestCall}
              onUpdateConsultation={(rowId, patch) => handleUpdateConsultation(rowId, patch)}
              onToast={showToast}
            />
          )}

          {view === 'crm' && (
            <CrmView
              patients={patients}
              onOpenPatientChat={handleOpenPatientFromOutside}
              onOpenNegotiation={(pid) => setCrmNegPatientId(pid)}
              onStartCall={handleRequestCall}
              onBackToSim={() => setView('simulacao')}
              onOpenQuickSim={handleOpenQuickSim}
              onToast={showToast}
            />
          )}

          {view === 'trilha' && (
            <IntegrationTrackView
              cfg={cfg}
              collaborators={collaborators}
              trilhaData={trilhaData}
              onUpdateTrilha={(person, next) => {
                const targetKey = resolveDisplayKeyForCollaborator(person);
                let mergedForSync = next;
                setTrilhaData((prev) => {
                  const existing = canonicalMapMergeAll(
                    prev,
                    targetKey,
                    canonicalPersonKey,
                    (acc, cur) => mergeTrilhaStore(acc, cur, ALL_TRILHA_ITEM_IDS)
                  );
                  mergedForSync = mergeTrilhaStore(existing, next, ALL_TRILHA_ITEM_IDS);
                  const updated = { ...prev, [targetKey]: mergedForSync };
                  saveStorage('ct_trilha_v1', updated);
                  return updated;
                });
                void persistSharedContent(
                  { trilhaData: { [targetKey]: mergedForSync } },
                  { keepalive: true, showErrorToast: true }
                );
              }}
              isAdmin={isAdmin}
              traineeName={activeCollaborator}
              onOpenQuickSim={handleOpenQuickSim}
              onToast={showToast}
            />
          )}

          {view === 'treinamento' && (
            <ScheduleView
              cfg={cfg}
              onUpdateConfig={handleUpdateConfig}
              records={cronoRecords}
              onSaveRecord={(person, rec) => {
                const targetKey = resolveDisplayKeyForCollaborator(person);
                setCronoRecords((prev) => {
                  const updated = { ...prev, [targetKey]: rec };
                  saveStorage('ct_crono_v1', updated);
                  return updated;
                });
                void persistSharedContent(
                  { cronoRecords: { [targetKey]: rec } },
                  { keepalive: true }
                );
              }}
              isAdmin={isAdmin}
              traineeName={activeCollaborator}
              onOpenQuickSim={handleOpenQuickSim}
              onToast={showToast}
            />
          )}

          {view === 'apadrinhamento' && (
            <MentorshipView
              cfg={cfg}
              isAdmin={isAdmin}
              traineeName={activeCollaborator}
              activeAdminLabel={activeAdminLabel}
              collaborators={collaborators}
              teamSubsectors={teamSubsectors}
              onChangeMemberSubsector={handleChangeMemberSubsector}
              mentorsByPerson={mentorsByPerson}
              onChangeMentor={(personKey, mentorName) => {
                setMentorsByPerson((prev) => {
                  const updated = { ...prev, [personKey]: mentorName };
                  saveStorage('ct_apad_mentors_v1', updated);
                  return updated;
                });
                void persistSharedContent({ mentorsByPerson: { [personKey]: mentorName } });
              }}
              commentsByPerson={mentorshipComments}
              onAddComment={(key, comment) => {
                let nextList: MentorshipComment[] = [comment];
                setMentorshipComments((prev) => {
                  nextList = [comment, ...(prev[key] || [])];
                  const updated = {
                    ...prev,
                    [key]: nextList,
                  };
                  saveStorage('ct_apad_v1', updated);
                  return updated;
                });
                void persistSharedContent(
                  { mentorshipComments: { [key]: nextList } },
                  { keepalive: true }
                );
              }}
              onDeleteComment={(key, cid) => {
                let nextList: MentorshipComment[] = [];
                setMentorshipComments((prev) => {
                  nextList = (prev[key] || []).filter((c) => c.id !== cid);
                  const updated = {
                    ...prev,
                    [key]: nextList,
                  };
                  saveStorage('ct_apad_v1', updated);
                  return updated;
                });
                void persistSharedContent({ mentorshipComments: { [key]: nextList } });
                showToast('Comentário removido.');
              }}
              chatsByPerson={mentorshipChats}
              onSendChatMsg={(key, msg) => {
                let nextList: MentorshipChatMsg[] = [msg];
                setMentorshipChats((prev) => {
                  nextList = [...(prev[key] || []), msg];
                  const updated = {
                    ...prev,
                    [key]: nextList,
                  };
                  saveStorage('ct_mchat_v1', updated);
                  return updated;
                });
                void persistSharedContent(
                  { mentorshipChats: { [key]: nextList } },
                  { keepalive: true }
                );
              }}
              onOpenQuickSim={handleOpenQuickSim}
              onToast={showToast}
            />
          )}

          {view === 'administracao' && isAdmin && (
            <AdminView
              cfg={cfg}
              onSaveConfig={handleUpdateConfig}
              teamSubsectors={teamSubsectors}
              onUpdateTeamSubsectors={(next) => {
                const normalized = normalizeTeamSubsectorsMap(next);
                setTeamSubsectors(normalized);
                saveStorage('ct_team_subs_v1', normalized);
                void persistSharedContent({ teamSubsectors: normalized });
                if (isSignedInVerifiedUser() && hasVerifiedAdminRef.current) {
                  Object.entries(normalized).forEach(([personKey, sub]) => {
                    void saveCollaboratorRecordToFirestore(personKey, { subsector: sub }, true);
                  });
                }
              }}
              videoOverrides={videoOverrides}
              sharedSceneAudios={sharedSceneAudios}
              sharedVoiceProfile={sharedVoiceProfile}
              onSaveSharedBundle={async (bundle) => {
                setVideoOverrides(bundle.videoOverrides);
                setSharedSceneAudios(bundle.sceneAudioUrls);
                setSharedVoiceProfile(bundle.sharedVoiceProfile);
                await persistSharedContent(bundle);
              }}
              onToast={showToast}
              aiConfigured={aiConfigured}
              speakerName={activeCollaborator}
              voiceProfile={voiceProfile}
              onUpdateVoiceProfile={handleUpdateVoiceProfile}
              simEvaluationsByPerson={simEvaluationsByPerson}
              collaborators={collaborators}
              onAddCollaborator={(name, subsector) =>
                handleAddCollaborator(name, { subsector, switchActive: false })
              }
              onRemoveCollaborator={handleRemoveCollaborator}
              adminTesterNames={ADMIN_DIRECTORY.map((a) => a.label)}
              onResetSim={() => handleResetSim()}
              onClearSimEvaluations={handleClearSimEvaluations}
            />
          )}
        </main>
      </div>

      <QuickSimulatorDrawer
        open={quickSim.open}
        onClose={() => setQuickSim({ open: false })}
        initialDeptKey={quickSim.deptKey}
        initialPatientId={quickSim.patientId}
        cfg={cfg}
        patients={patients}
        setPatients={setPatients}
        aiConfigured={aiConfigured}
        isAdmin={isAdmin}
        reciclagemUnlocked={activeRecSimUnlocked}
        activeCollaborator={activeSimTesterName}
        evaluatorName={activeAdminLabel || 'ADM'}
        summary={traineeSummary}
        onOpenFullSimulator={(dKey, pid) => handleLaunchPractice(dKey, pid)}
        onResetSim={() => handleResetSim()}
        onResetSingleSim={handleResetSinglePatient}
        onSignalPractice={handleSignalPractice}
        onSyncConsultation={handleSyncConsultationFromPatient}
        onCaseEvaluated={handleCaseEvaluated}
        onEvaluateSimulation={handleSaveSimulationEval}
        onStartCall={handleRequestCall}
        onToast={showToast}
      />

      {solDrawerForm && (
        <SolicitationDrawer
          initialForm={solDrawerForm}
          patients={patients}
          onClose={() => setSolDrawerForm(null)}
          onSave={handleSaveSolicitation}
          onOpenChat={(pid) => {
            setSolDrawerForm(null);
            handleOpenPatientFromOutside(pid);
          }}
          onForwardToChat={(pid, text, label) => handleForwardToChat(pid, text, label, false)}
          onToast={showToast}
        />
      )}

      {crmNegPatientId && (() => {
        const crmPatient = patients.find((p) => p.id === crmNegPatientId);
        if (!crmPatient) return null;
        return (
          <NegotiationModal
            key={crmPatient.id}
            patient={crmPatient}
            onClose={() => setCrmNegPatientId(null)}
            onToast={showToast}
            onStartCall={handleRequestCall}
            onOpenChat={(pid) => {
              setCrmNegPatientId(null);
              handleOpenPatientFromOutside(pid);
            }}
            onOpenSolicitation={(pid, mode) => {
              setCrmNegPatientId(null);
              handleOpenSolModal(pid, mode);
            }}
            onReschedule={(payload) => {
              const dataDash = payload.dataBr.replaceAll('/', '-');
              const isNew = payload.mode === 'new';
              const nextStatus = isNew ? 'Aguardando consulta' : 'Reagendada';
              const nextPaymentStatus = isNew
                ? payload.pagamento === 'sem_pagamento'
                  ? 'Gratuita'
                  : 'Paga'
                : crmPatient.paymentStatus;
              const nextNome = payload.pacienteNome?.trim() || crmPatient.nome;
              const nextFirst = nextNome.split(' ')[0] || crmPatient.first;
              const nextEmail = payload.pacienteEmail?.trim() || crmPatient.email;
              const nextTipo = payload.tipo || crmPatient.tipo;
              setPatients((prev) =>
                prev.map((p) =>
                  p.id !== crmPatient.id
                    ? p
                    : {
                        ...p,
                        nome: nextNome,
                        first: nextFirst,
                        email: nextEmail,
                        tipo: nextTipo,
                        data: dataDash,
                        hora: payload.hora,
                        medico: payload.medico,
                        status: nextStatus,
                        manualScheduled: true,
                        paymentStatus: nextPaymentStatus,
                        pipeline: 'Consulta Médica',
                        crm: 'Agendamento Feito',
                        opCount: payload.sendToChat ? p.opCount + 1 : p.opCount,
                        msgs: [
                          ...p.msgs,
                          {
                            id: `crm_reag_${Date.now()}`,
                            from: 'evt',
                            text: isNew
                              ? `Consulta agendada: ${payload.dataBr} às ${payload.hora} · ${payload.medico}`
                              : `Reagendamento: ${payload.dataBr} às ${payload.hora} · ${payload.medico}`,
                            t: nowTime(),
                            ts: Date.now(),
                          },
                          ...(payload.sendToChat
                            ? [
                                {
                                  id: `crm_reag_op_${Date.now()}`,
                                  from: 'op' as const,
                                  label: isNew
                                    ? 'Agendamento confirmado'
                                    : 'Reagendamento confirmado',
                                  text: buildScheduledPatientChatMessage({
                                    proc: crmPatient.proc,
                                    firstName: nextFirst,
                                    dataBr: payload.dataBr,
                                    hora: payload.hora,
                                    medico: payload.medico,
                                    isNew,
                                    tipo: nextTipo,
                                    link: crmPatient.link,
                                  }),
                                  t: nowTime(),
                                  ts: Date.now(),
                                },
                              ]
                            : []),
                        ],
                      }
                )
              );
              handleSyncConsultationFromPatient(crmPatient.id, {
                dateKey: payload.dateKey,
                dataBr: payload.dataBr,
                hora: payload.hora,
                medico: payload.medico,
                status: nextStatus,
                nome: nextNome,
                proc: crmPatient.proc,
                tipo: nextTipo,
              });
              handleSignalPractice(isNew ? 'd1_1' : 'd1_2');
              showToast(
                payload.sendToChat
                  ? `Consulta salva no CRM e encaminhada ao chat de ${nextNome} (${payload.dataBr} às ${payload.hora}).`
                  : `Consulta de ${nextNome} salva no CRM (${payload.dataBr} às ${payload.hora}).`
              );
            }}
            onChangeDoctor={(medico, sendToChat) => {
              setPatients((prev) =>
                prev.map((p) =>
                  p.id !== crmPatient.id
                    ? p
                    : {
                        ...p,
                        medico,
                        opCount: sendToChat ? p.opCount + 1 : p.opCount,
                        msgs: [
                          ...p.msgs,
                          {
                            id: `crm_doc_${Date.now()}`,
                            from: 'evt',
                            text: `Médico alterado para ${medico}`,
                            t: nowTime(),
                            ts: Date.now(),
                          },
                          ...(sendToChat
                            ? [
                                {
                                  id: `crm_doc_op_${Date.now()}`,
                                  from: 'op' as const,
                                  label: 'Alteração de médico',
                                  text: `Informamos que sua consulta foi atualizada para atendimento com ${medico}, mantendo o dia ${p.data.replaceAll('-', '/')} às ${p.hora}.`,
                                  t: nowTime(),
                                  ts: Date.now(),
                                },
                              ]
                            : []),
                        ],
                      }
                )
              );
              handleSyncConsultationFromPatient(crmPatient.id, { medico });
              showToast(`Médico atualizado para ${medico}.`);
            }}
            onChangeStatus={(nextStatus, sendToChat) => {
              setPatients((prev) =>
                prev.map((p) =>
                  p.id !== crmPatient.id
                    ? p
                    : {
                        ...p,
                        status: nextStatus,
                        opCount: sendToChat && nextStatus === 'Confirmada' ? p.opCount + 1 : p.opCount,
                        msgs: [
                          ...p.msgs,
                          {
                            id: `crm_st_${Date.now()}`,
                            from: 'evt',
                            text: `Status da consulta alterado para "${nextStatus}"`,
                            t: nowTime(),
                            ts: Date.now(),
                          },
                          ...(sendToChat && nextStatus === 'Confirmada'
                            ? [
                                {
                                  id: `crm_st_op_${Date.now()}`,
                                  from: 'op' as const,
                                  label: 'Agendamento confirmado',
                                  text: `Sua consulta de ${p.data.replaceAll('-', '/')} às ${p.hora} com ${p.medico} está confirmada!`,
                                  t: nowTime(),
                                  ts: Date.now(),
                                },
                              ]
                            : []),
                        ],
                      }
                )
              );
              handleSyncConsultationFromPatient(crmPatient.id, { status: nextStatus });
              showToast(`Status atualizado para ${nextStatus}.`);
            }}
            onChangePipelineStage={(pipeline, stage) => {
              setPatients((prev) =>
                prev.map((p) =>
                  p.id !== crmPatient.id
                    ? p
                    : {
                        ...p,
                        pipeline,
                        crm: stage as PatientCase['crm'],
                        msgs: [
                          ...p.msgs,
                          {
                            id: `crm_stage_${Date.now()}`,
                            from: 'evt',
                            text: `Pipeline e etapa alterados para "${pipeline} · ${stage}"`,
                            t: nowTime(),
                            ts: Date.now(),
                          },
                        ],
                      }
                )
              );
            }}
            onAddNote={(text, tipo = 'Nota') => {
              setPatients((prev) =>
                prev.map((p) =>
                  p.id !== crmPatient.id
                    ? p
                    : {
                        ...p,
                        notas: [
                          ...p.notas,
                          { id: `crm_n_${Date.now()}`, tipo, text, t: nowTime() },
                        ],
                      }
                )
              );
              showToast('Nota adicionada ao paciente.');
            }}
            onForwardToChat={(text, label) => {
              handleForwardToChat(crmPatient.id, text, label, false);
              setCrmNegPatientId(null);
            }}
          />
        );
      })()}

      <PhoneDialerOverlay
        pendingCallPatient={pendingCallPatient}
        dialerOpen={dialerState.open}
        dialerPatient={dialerState.patient}
        attendantName={activeCollaborator}
        onCancelConfirm={() => setPendingCallPatient(null)}
        onConfirmCall={handleConfirmCall}
        onCloseDialer={() => setDialerState({ open: false, patient: null })}
        onOpenPatientChat={(pid) => {
          setDialerState({ open: false, patient: null });
          handleOpenPatientFromOutside(pid);
        }}
        onOpenNegotiation={(pid) => {
          setDialerState({ open: false, patient: null });
          setCrmNegPatientId(pid);
        }}
        onLogCallResult={handleLogCallResult}
        onToast={showToast}
      />

      <CoachOverlay
        active={coachState.active}
        steps={coachState.steps}
        stepIndex={coachState.index}
        onAdvance={handleAdvanceCoach}
        onStop={(msg) => {
          setCoachState({ active: false, steps: [], index: 0, doneMsg: '' });
          if (msg) showToast(msg);
        }}
        cfg={cfg}
      />

      <GoogleAccessModal
        open={googleModalOpen && !googleUser}
        loading={googleAuthLoading}
        error={googleAuthError}
        onGoogleSignIn={handleGoogleSignIn}
        onContinueWithoutLogin={handleDismissGoogleModal}
      />

      <AdminMonitorModal
        open={isAdmin && adminMonitorOpen}
        onClose={() => setAdminMonitorOpen(false)}
        activeAdminLabel={activeAdminLabel}
        collaborators={collaborators}
        adminTesterNames={ADMIN_DIRECTORY.map((a) => a.label)}
        activeCollaborator={activeCollaborator}
        onSelectCollaborator={handleChangeCollaborator}
        traineeByPerson={traineeByPerson}
        reciclagemByPerson={reciclagemByPerson}
        trilhaData={trilhaData}
        cronoRecords={cronoRecords}
        teamSubsectors={teamSubsectors}
        opsAccessOverrides={opsAccessOverrides}
        onToggleOpsAccess={handleToggleOpsAccess}
        reciclagemAccessOverrides={reciclagemAccessOverrides}
        onToggleReciclagemAccess={handleToggleReciclagemAccess}
        simEvaluationsByPerson={simEvaluationsByPerson}
        simRespondedCasesByPerson={simRespondedCasesByPerson}
        activeSimTesterName={activeSimTesterName}
        patients={patients}
        aiConfigured={aiConfigured}
        customRules={cfg.roteiroCustom}
        onEvaluateSimulation={(evalRes) => {
          handleSaveSimulationEval(evalRes);
          handleCaseEvaluated(evalRes.approved);
        }}
        onResetSim={(personName) => handleResetSim(personName)}
        onClearSimEvaluations={handleClearSimEvaluations}
        onAddCollaborator={(name, subsector) =>
          handleAddCollaborator(name, { subsector, switchActive: false })
        }
        onRemoveCollaborator={handleRemoveCollaborator}
        onRefreshSync={refreshSharedContent}
        onGoView={handleSelectView}
      />

      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed left-1/2 -translate-x-1/2 bottom-5 z-[70] rounded-xl bg-[var(--ink)] text-[var(--bg)] px-4 py-2.5 text-xs font-semibold shadow-2xl max-w-[calc(100vw-32px)]"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
