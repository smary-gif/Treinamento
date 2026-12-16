import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  ADMIN_DIRECTORY,
  canonicalPersonKey,
  EQUIPE,
  isAdminCollaboratorName,
  TRILHA_STAGES,
} from '../data/defaults';
import type {
  AiVoiceProfile,
  CronoRecord,
  EditableVideoScript,
  MentorshipChatMsg,
  MentorshipComment,
  PatientCase,
  PortalConfig,
  ReciclagemPersonProgress,
  SharedPortalContent,
  SimulationCaseEval,
  TraineeProgressStore,
  TrilhaStore,
} from '../types';
import { filterValidEvaluations, isPhantomSeededEvaluation } from '../utils/evaluation';
import { norm } from '../utils/helpers';
import {
  getCaseLastActivityTs,
  mergeCronoRecords,
  mergeMentorshipChats,
  mergeMentorshipComments,
  mergePatientCaseLists,
  mergeReciclagemProgress,
  mergeSimEvaluations,
  mergeTraineeProgress,
  mergeTrilhaStore,
} from '../utils/persistenceMerge';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

const ALL_TRILHA_ITEM_IDS = TRILHA_STAGES.flatMap((s) => s.items.map(([id]) => id));
const MAX_FIRESTORE_CASES_JSON_BYTES = 520_000;

export interface FirestorePortalSettingsDoc {
  settingId: string;
  cfg?: PortalConfig;
  videoOverrides?: Record<string, EditableVideoScript>;
  sceneAudioUrls?: Record<string, string>;
  sharedVoiceProfile?: AiVoiceProfile | null;
  teamSubsectors?: Record<string, string>;
  opsAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  reciclagemAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  recSimAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  customCollaborators?: string[];
  updatedByUid: string;
}

export interface FirestoreCollaboratorRecordDoc {
  personId: string;
  personName: string;
  ownerUid: string;
  ownerEmail: string;
  createdByUid: string;
  traineeProgress?: TraineeProgressStore;
  reciclagemProgress?: ReciclagemPersonProgress;
  trilha?: TrilhaStore;
  crono?: CronoRecord | null;
  mentorName?: string;
  subsector?: string;
  mentorshipComments?: MentorshipComment[];
  mentorshipChats?: MentorshipChatMsg[];
  simEvaluations?: SimulationCaseEval[];
  simRespondedCases?: PatientCase[];
}

export function toSafePersonDocId(rawName: string): string {
  const canonical = canonicalPersonKey(rawName) || norm(rawName);
  const slug = canonical
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100);
  return slug || 'colaboradora';
}

export function resolvePersonEmail(rawName: string): string {
  const key = canonicalPersonKey(rawName);
  const member = EQUIPE.find((m) => canonicalPersonKey(m.nome) === key);
  if (member?.email) return member.email.trim().toLowerCase();

  const normalized = norm(rawName);
  const adminMatch = ADMIN_DIRECTORY.find(
    (adm) =>
      norm(adm.label) === normalized ||
      adm.aliases.some((alias) => normalized === alias || normalized.startsWith(`${alias} `))
  );
  if (adminMatch?.emails?.[0]) return adminMatch.emails[0].trim().toLowerCase();
  return '';
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (typeof v === 'number' && !Number.isFinite(v)) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

function compactSingleCaseForFirestore(c: PatientCase, maxMsgs = 80): PatientCase {
  const cleanNotas = Array.isArray(c.notas)
    ? c.notas.slice(-25).map((n) => ({
        ...n,
        audio:
          typeof n.audio === 'string' && n.audio.startsWith('data:') && n.audio.length > 1_500
            ? null
            : n.audio ?? null,
      }))
    : [];
  const cleanMsgs = Array.isArray(c.msgs) ? c.msgs.slice(-maxMsgs) : [];
  const compactSc = c.sc
    ? {
        ...(c.sc.id ? { id: c.sc.id } : {}),
        ...(c.sc.tipo ? { tipo: c.sc.tipo } : {}),
        ...(c.sc.origem ? { origem: c.sc.origem } : {}),
        ...(c.sc.nivel ? { nivel: c.sc.nivel } : {}),
        ...(c.sc.critico ? { critico: c.sc.critico } : {}),
        desc: typeof c.sc.desc === 'string' ? c.sc.desc.slice(0, 320) : '',
        ...(c.sc.crm ? { crm: c.sc.crm } : {}),
      }
    : { desc: '' };

  const { scriptIdx: _omitScriptIdx, ...rest } = c;
  return stripUndefinedDeep({
    ...rest,
    typing: false,
    sc: compactSc,
    hist: { consultas: [], entregas: [] },
    medMsgs: [],
    msgs: cleanMsgs,
    notas: cleanNotas,
  });
}

function sanitizePatientCasesForFirestore(cases: PatientCase[]): PatientCase[] {
  const sorted = [...cases]
    .filter((c) => Boolean(c?.id))
    .sort((a, b) => getCaseLastActivityTs(a) - getCaseLastActivityTs(b))
    .slice(-45);

  let compacted = sorted.map((c) => compactSingleCaseForFirestore(c, 80));
  if (JSON.stringify(compacted).length <= MAX_FIRESTORE_CASES_JSON_BYTES) {
    return compacted;
  }

  compacted = sorted.slice(-30).map((c) => compactSingleCaseForFirestore(c, 45));
  while (compacted.length > 5 && JSON.stringify(compacted).length > MAX_FIRESTORE_CASES_JSON_BYTES) {
    compacted = compacted.slice(1);
  }
  return compacted;
}

function sanitizePortalSettingsPatch(
  patch: Partial<Omit<FirestorePortalSettingsDoc, 'settingId' | 'updatedByUid'>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.cfg !== undefined) out.cfg = stripUndefinedDeep(patch.cfg);
  if (patch.videoOverrides !== undefined) {
    out.videoOverrides = stripUndefinedDeep(patch.videoOverrides);
  }
  if (patch.sceneAudioUrls !== undefined) {
    const cleanUrls: Record<string, string> = {};
    Object.entries(patch.sceneAudioUrls || {}).forEach(([k, url]) => {
      if (typeof url === 'string' && (!url.startsWith('data:') || url.length <= 50_000)) {
        cleanUrls[k] = url;
      }
    });
    out.sceneAudioUrls = cleanUrls;
  }
  if (patch.sharedVoiceProfile !== undefined) {
    out.sharedVoiceProfile = patch.sharedVoiceProfile
      ? stripUndefinedDeep(patch.sharedVoiceProfile)
      : null;
  }
  if (patch.teamSubsectors !== undefined) {
    const normalizedSubs: Record<string, string> = {};
    Object.entries(patch.teamSubsectors || {}).forEach(([k, v]) => {
      const cleanVal = String(v || '').trim();
      const canon = canonicalPersonKey(k);
      if (!canon || !cleanVal) return;
      if (k === canon || !normalizedSubs[canon]) {
        normalizedSubs[canon] = cleanVal;
      }
    });
    out.teamSubsectors = stripUndefinedDeep(normalizedSubs);
  }
  if (patch.opsAccessOverrides !== undefined) {
    out.opsAccessOverrides = stripUndefinedDeep(patch.opsAccessOverrides);
  }
  if (patch.reciclagemAccessOverrides !== undefined) {
    out.reciclagemAccessOverrides = stripUndefinedDeep(patch.reciclagemAccessOverrides);
  }
  if (patch.recSimAccessOverrides !== undefined) {
    out.recSimAccessOverrides = stripUndefinedDeep(patch.recSimAccessOverrides);
  }
  if (patch.customCollaborators !== undefined) {
    out.customCollaborators = patch.customCollaborators
      .map((s) => String(s || '').trim().slice(0, 120))
      .filter((s) => s.length > 0 && !isAdminCollaboratorName(s))
      .slice(0, 100);
  }
  return out;
}

function sanitizeCollaboratorPatch(
  patch: Partial<FirestoreCollaboratorRecordDoc>,
  isAdminUser: boolean,
  isCreate: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.traineeProgress !== undefined) {
    out.traineeProgress = stripUndefinedDeep(patch.traineeProgress);
  }
  if (patch.reciclagemProgress !== undefined) {
    out.reciclagemProgress = stripUndefinedDeep(patch.reciclagemProgress);
  }
  if (patch.trilha !== undefined) {
    out.trilha = stripUndefinedDeep(patch.trilha);
  }
  if (patch.crono !== undefined) {
    out.crono = patch.crono ? stripUndefinedDeep(patch.crono) : null;
  }
  if (patch.mentorshipComments !== undefined) {
    out.mentorshipComments = stripUndefinedDeep(patch.mentorshipComments.slice(0, 150));
  }
  if (patch.mentorshipChats !== undefined) {
    out.mentorshipChats = stripUndefinedDeep(patch.mentorshipChats.slice(-300));
  }
  if (patch.simEvaluations !== undefined) {
    out.simEvaluations = stripUndefinedDeep(
      filterValidEvaluations(patch.simEvaluations).slice(-100)
    );
  }
  if (patch.simRespondedCases !== undefined) {
    out.simRespondedCases = sanitizePatientCasesForFirestore(patch.simRespondedCases);
  }
  if (isAdminUser) {
    if (patch.mentorName !== undefined) {
      out.mentorName = String(patch.mentorName || '').slice(0, 120);
    }
    if (patch.subsector !== undefined) {
      out.subsector = String(patch.subsector || '').slice(0, 80);
    }
    if (!isCreate && patch.personName !== undefined && patch.personName.trim()) {
      out.personName = patch.personName.trim().slice(0, 120);
    }
  }
  return out;
}

export function isSignedInVerifiedUser(): boolean {
  const u = auth.currentUser;
  return Boolean(u && u.email && u.emailVerified);
}

export async function ensureAdminUserDoc(
  uid: string,
  email: string,
  label: string
): Promise<void> {
  if (!isSignedInVerifiedUser()) return;
  const path = `admins/${uid}`;
  const ref = doc(db, 'admins', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email: email.trim().toLowerCase().slice(0, 160),
        label: (label || 'ADM').trim().slice(0, 80),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function savePortalSettingsToFirestore(
  patch: Partial<Omit<FirestorePortalSettingsDoc, 'settingId' | 'updatedByUid'>>,
  isAdminUser: boolean
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAdminUser) return;

  const cleanPatch = sanitizePortalSettingsPatch(patch);
  if (Object.keys(cleanPatch).length === 0) return;

  const path = 'portalSettings/main';
  const ref = doc(db, 'portalSettings', 'main');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        settingId: 'main',
        updatedByUid: user.uid,
        ...cleanPatch,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...cleanPatch,
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function isFirestorePermissionError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || '').toLowerCase();
  const msg = String((err as { message?: string })?.message || '').toLowerCase();
  return (
    code === 'permission-denied' ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission_denied')
  );
}

function isFirestoreSizeError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || '').toLowerCase();
  const msg = String((err as { message?: string })?.message || '').toLowerCase();
  return (
    code === 'invalid-argument' ||
    code === 'resource-exhausted' ||
    msg.includes('maximum allowed size') ||
    msg.includes('exceeds the maximum') ||
    msg.includes('document size')
  );
}

async function writeCollaboratorDocInternal(
  targetPersonId: string,
  cleanName: string,
  patch: Partial<FirestoreCollaboratorRecordDoc>,
  isAdminUser: boolean
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !user.email) return;

  const ref = doc(db, 'collaboratorRecords', targetPersonId);
  const snap = await getDoc(ref);

  if (!snap.exists()) {
    const cleanFields = sanitizeCollaboratorPatch(patch, isAdminUser, true);
    const userEmail = user.email.trim().toLowerCase();
    const resolvedEmail = isAdminUser
      ? resolvePersonEmail(cleanName) || (isAdminCollaboratorName(cleanName) ? userEmail : '')
      : userEmail;
    const ownerUid = isAdminUser
      ? resolvedEmail === userEmail
        ? user.uid
        : ''
      : user.uid;

    await setDoc(ref, {
      personId: targetPersonId,
      personName: cleanName,
      ownerUid,
      ownerEmail: resolvedEmail.slice(0, 160),
      createdByUid: user.uid,
      ...cleanFields,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return;
  }

  const existing = snap.data() as Partial<FirestoreCollaboratorRecordDoc>;
  const cleanFields = sanitizeCollaboratorPatch(patch, isAdminUser, false);
  const shouldClaim =
    !isAdminUser &&
    !existing.ownerUid &&
    existing.ownerEmail &&
    existing.ownerEmail.toLowerCase() === user.email.toLowerCase();

  if (Object.keys(cleanFields).length === 0 && !shouldClaim) return;

  await updateDoc(ref, {
    ...cleanFields,
    ...(shouldClaim ? { ownerUid: user.uid } : {}),
    updatedAt: serverTimestamp(),
  });
}

export async function saveCollaboratorRecordToFirestore(
  personName: string,
  patch: Partial<FirestoreCollaboratorRecordDoc>,
  isAdminUser: boolean,
  activeSelfName?: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !user.email) return;

  const cleanName = personName.trim().slice(0, 120);
  if (!cleanName) return;

  // Non-admin users may only persist their own collaborator record
  if (
    !isAdminUser &&
    activeSelfName &&
    canonicalPersonKey(cleanName) !== canonicalPersonKey(activeSelfName)
  ) {
    return;
  }

  const personId = toSafePersonDocId(cleanName);
  const path = `collaboratorRecords/${personId}`;

  const tryWriteWithSizeGuard = async (targetDocId: string) => {
    try {
      await writeCollaboratorDocInternal(targetDocId, cleanName, patch, isAdminUser);
    } catch (err) {
      if (isFirestoreSizeError(err) && patch.simRespondedCases !== undefined) {
        const reducedCases = patch.simRespondedCases
          .slice(-15)
          .map((c) => compactSingleCaseForFirestore(c, 30));
        try {
          await writeCollaboratorDocInternal(
            targetDocId,
            cleanName,
            { ...patch, simRespondedCases: reducedCases },
            isAdminUser
          );
          return;
        } catch (retryErr) {
          if (isFirestoreSizeError(retryErr)) {
            const { simRespondedCases: _omitCases, ...corePatch } = patch;
            if (Object.keys(corePatch).length > 0) {
              await writeCollaboratorDocInternal(targetDocId, cleanName, corePatch, isAdminUser);
              return;
            }
          }
          throw retryErr;
        }
      }
      throw err;
    }
  };

  try {
    await tryWriteWithSizeGuard(personId);
  } catch (error) {
    if (!isAdminUser && isFirestorePermissionError(error)) {
      const uidSuffix = user.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'u';
      const personalDocId = `${personId.slice(0, 100)}__${uidSuffix}`.slice(0, 120);
      try {
        await tryWriteWithSizeGuard(personalDocId);
        return;
      } catch (fallbackErr) {
        handleFirestoreError(fallbackErr, OperationType.WRITE, `collaboratorRecords/${personalDocId}`);
      }
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeToPortalFirestore(params: {
  uid: string;
  email: string;
  isAdminUser: boolean;
  onSettingsUpdate: (settings: Partial<FirestorePortalSettingsDoc>) => void;
  onCollaboratorDocsUpdate: (docs: FirestoreCollaboratorRecordDoc[]) => void;
}): Unsubscribe {
  const { uid, email, isAdminUser, onSettingsUpdate, onCollaboratorDocsUpdate } = params;
  const cleanEmail = email.trim().toLowerCase();
  const unsubs: Unsubscribe[] = [];

  const settingsRef = doc(db, 'portalSettings', 'main');
  unsubs.push(
    onSnapshot(
      settingsRef,
      (snap) => {
        if (snap.exists()) {
          onSettingsUpdate(snap.data() as Partial<FirestorePortalSettingsDoc>);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'portalSettings/main');
      }
    )
  );

  if (isAdminUser) {
    const colRef = collection(db, 'collaboratorRecords');
    unsubs.push(
      onSnapshot(
        colRef,
        (snapshot) => {
          const docs = snapshot.docs.map(
            (d) => d.data() as FirestoreCollaboratorRecordDoc
          );
          onCollaboratorDocsUpdate(docs);
        },
        (error) => {
          handleFirestoreError(error, OperationType.LIST, 'collaboratorRecords');
        }
      )
    );
  } else {
    const docsById = new Map<string, FirestoreCollaboratorRecordDoc>();
    const emitMerged = () => {
      onCollaboratorDocsUpdate(Array.from(docsById.values()));
    };

    const qByUid = query(
      collection(db, 'collaboratorRecords'),
      where('ownerUid', '==', uid)
    );
    unsubs.push(
      onSnapshot(
        qByUid,
        (snapshot) => {
          snapshot.docs.forEach((d) => {
            docsById.set(d.id, d.data() as FirestoreCollaboratorRecordDoc);
          });
          emitMerged();
        },
        (error) => {
          handleFirestoreError(error, OperationType.LIST, 'collaboratorRecords(ownerUid)');
        }
      )
    );

    if (cleanEmail) {
      const qByEmail = query(
        collection(db, 'collaboratorRecords'),
        where('ownerEmail', '==', cleanEmail)
      );
      unsubs.push(
        onSnapshot(
          qByEmail,
          (snapshot) => {
            snapshot.docs.forEach((d) => {
              const data = d.data() as FirestoreCollaboratorRecordDoc;
              docsById.set(d.id, data);
              if (!data.ownerUid && data.ownerEmail?.toLowerCase() === cleanEmail) {
                void updateDoc(doc(db, 'collaboratorRecords', d.id), {
                  ownerUid: uid,
                  updatedAt: serverTimestamp(),
                }).catch((err) => {
                  handleFirestoreError(err, OperationType.UPDATE, `collaboratorRecords/${d.id}`);
                });
              }
            });
            emitMerged();
          },
          (error) => {
            handleFirestoreError(error, OperationType.LIST, 'collaboratorRecords(ownerEmail)');
          }
        )
      );
    }
  }

  return () => {
    unsubs.forEach((fn) => fn());
  };
}

export async function fetchAllFirestoreSnapshot(isAdminUser: boolean): Promise<{
  settings: Partial<FirestorePortalSettingsDoc> | null;
  records: FirestoreCollaboratorRecordDoc[];
}> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return { settings: null, records: [] };
  }

  let settings: Partial<FirestorePortalSettingsDoc> | null = null;
  try {
    const snap = await getDoc(doc(db, 'portalSettings', 'main'));
    if (snap.exists()) {
      settings = snap.data() as Partial<FirestorePortalSettingsDoc>;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'portalSettings/main');
  }

  const recordsById = new Map<string, FirestoreCollaboratorRecordDoc>();
  if (isAdminUser) {
    try {
      const snap = await getDocs(collection(db, 'collaboratorRecords'));
      snap.docs.forEach((d) => {
        recordsById.set(d.id, d.data() as FirestoreCollaboratorRecordDoc);
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'collaboratorRecords');
    }
  } else {
    try {
      const qUid = query(
        collection(db, 'collaboratorRecords'),
        where('ownerUid', '==', user.uid)
      );
      const snapUid = await getDocs(qUid);
      snapUid.docs.forEach((d) => {
        recordsById.set(d.id, d.data() as FirestoreCollaboratorRecordDoc);
      });
      if (user.email) {
        const qEmail = query(
          collection(db, 'collaboratorRecords'),
          where('ownerEmail', '==', user.email.toLowerCase())
        );
        const snapEmail = await getDocs(qEmail);
        snapEmail.docs.forEach((d) => {
          recordsById.set(d.id, d.data() as FirestoreCollaboratorRecordDoc);
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'collaboratorRecords');
    }
  }

  return { settings, records: Array.from(recordsById.values()) };
}

function hasMeaningfulTrainee(t?: TraineeProgressStore): boolean {
  if (!t) return false;
  return (
    Object.values(t.prac || {}).some(Boolean) ||
    Object.keys(t.best || {}).length > 0 ||
    Object.keys(t.tries || {}).length > 0 ||
    Object.values(t.simSignals || {}).some(Boolean) ||
    (t.aiCasesEvaluated || 0) > 0 ||
    (t.aiCasesApproved || 0) > 0
  );
}

function hasMeaningfulReciclagem(r?: ReciclagemPersonProgress): boolean {
  if (!r) return false;
  return (
    Object.values(r.checklist || {}).some(Boolean) ||
    (r.examTries || 0) > 0 ||
    typeof r.examBest === 'number' ||
    (r.calibracoes || []).length > 0 ||
    Boolean(r.obsLideranca?.trim())
  );
}

function hasMeaningfulTrilha(tr?: TrilhaStore): boolean {
  if (!tr) return false;
  return (
    Boolean(tr.completedAt) ||
    Object.values(tr.items || {}).some(Boolean) ||
    Object.keys(tr.quiz || {}).length > 0 ||
    Object.keys(tr.valid || {}).length > 0
  );
}

function hasMeaningfulCrono(c?: CronoRecord | null): boolean {
  if (!c) return false;
  return (
    Object.keys(c.subs || {}).length > 0 ||
    Boolean(c.obsGeral?.trim()) ||
    Boolean(c.statusManual?.trim())
  );
}

export async function migrateMissingLocalDataToFirestore(params: {
  isAdminUser: boolean;
  activeSelfName: string;
  localSnapshot: SharedPortalContent;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !user.email) return;

  const { isAdminUser, activeSelfName, localSnapshot } = params;
  const { settings, records } = await fetchAllFirestoreSnapshot(isAdminUser);
  const existingByDocId = new Map(records.map((r) => [r.personId, r]));

  if (isAdminUser && !settings) {
    await savePortalSettingsToFirestore(
      {
        cfg: localSnapshot.cfg,
        videoOverrides: localSnapshot.videoOverrides,
        sceneAudioUrls: localSnapshot.sceneAudioUrls,
        sharedVoiceProfile: localSnapshot.sharedVoiceProfile,
        teamSubsectors: localSnapshot.teamSubsectors,
        opsAccessOverrides: localSnapshot.opsAccessOverrides,
        reciclagemAccessOverrides: localSnapshot.reciclagemAccessOverrides,
        recSimAccessOverrides: localSnapshot.recSimAccessOverrides,
        customCollaborators: localSnapshot.customCollaborators,
      },
      true
    );
  } else if (isAdminUser && settings?.teamSubsectors) {
    const rawSubs = settings.teamSubsectors;
    const rawEntries = Object.entries(rawSubs);
    const hasNonCanonicalKeys = rawEntries.some(([k]) => k !== canonicalPersonKey(k));
    if (hasNonCanonicalKeys) {
      const cleanedSubs: Record<string, string> = {};
      rawEntries.forEach(([k, v]) => {
        const canon = canonicalPersonKey(k);
        const cleanVal = String(v || '').trim();
        if (!canon || !cleanVal) return;
        const memberDefault = EQUIPE.find((m) => canonicalPersonKey(m.nome) === canon);
        // Drop legacy un-canonicalized display-name overrides that conflict with official EQUIPE subsector
        if (k !== canon && memberDefault && cleanVal !== memberDefault.subsetor && !rawSubs[canon]) {
          return;
        }
        if (k === canon || !cleanedSubs[canon]) {
          cleanedSubs[canon] = cleanVal;
        }
      });
      await savePortalSettingsToFirestore({ teamSubsectors: cleanedSubs }, true);
    }
  }

  const allPersonNames = new Set<string>();
  const addKeys = (rec?: Record<string, unknown>) => {
    if (!rec) return;
    Object.keys(rec).forEach((k) => {
      if (k.trim()) allPersonNames.add(k.trim());
    });
  };
  addKeys(localSnapshot.traineeByPerson);
  addKeys(localSnapshot.reciclagemByPerson);
  addKeys(localSnapshot.trilhaData);
  addKeys(localSnapshot.cronoRecords);
  addKeys(localSnapshot.mentorsByPerson);
  addKeys(localSnapshot.mentorshipComments);
  addKeys(localSnapshot.mentorshipChats);
  addKeys(localSnapshot.simEvaluationsByPerson);
  addKeys(localSnapshot.simRespondedCasesByPerson);

  const byDocId = new Map<string, { displayName: string; keys: string[] }>();
  allPersonNames.forEach((name) => {
    const docId = toSafePersonDocId(name);
    const entry = byDocId.get(docId) || { displayName: name, keys: [] };
    entry.keys.push(name);
    if (name.length > entry.displayName.length) {
      entry.displayName = name;
    }
    byDocId.set(docId, entry);
  });

  const existingByCanon = new Map<string, FirestoreCollaboratorRecordDoc>();
  records.forEach((rec) => {
    const docKey = canonicalPersonKey(rec.personName || rec.personId) || rec.personId;
    const prev = existingByCanon.get(docKey);
    if (!prev) {
      existingByCanon.set(docKey, rec);
      return;
    }
    existingByCanon.set(docKey, {
      ...prev,
      ...rec,
      traineeProgress: mergeTraineeProgress(prev.traineeProgress, rec.traineeProgress),
      reciclagemProgress: mergeReciclagemProgress(prev.reciclagemProgress, rec.reciclagemProgress),
      trilha: mergeTrilhaStore(prev.trilha, rec.trilha, ALL_TRILHA_ITEM_IDS),
      crono: mergeCronoRecords(prev.crono, rec.crono),
      mentorshipComments: mergeMentorshipComments(prev.mentorshipComments, rec.mentorshipComments),
      mentorshipChats: mergeMentorshipChats(prev.mentorshipChats, rec.mentorshipChats),
      simEvaluations: mergeSimEvaluations(prev.simEvaluations, rec.simEvaluations),
      simRespondedCases: mergePatientCaseLists(prev.simRespondedCases, rec.simRespondedCases),
    });
  });

  const pickAllVals = <T>(map: Record<string, T> | undefined, keys: string[]): T[] => {
    if (!map) return [];
    const vals: T[] = [];
    const seenKeys = new Set<string>();
    const canonSet = new Set(keys.map((k) => canonicalPersonKey(k)).filter(Boolean));
    Object.entries(map).forEach(([k, v]) => {
      if (v === undefined) return;
      if (keys.includes(k) || canonSet.has(canonicalPersonKey(k))) {
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          vals.push(v);
        }
      }
    });
    return vals;
  };

  for (const [docId, group] of byDocId.entries()) {
    if (
      !isAdminUser &&
      canonicalPersonKey(group.displayName) !== canonicalPersonKey(activeSelfName)
    ) {
      continue;
    }

    const canonKey = canonicalPersonKey(group.displayName) || docId;
    const remote = existingByDocId.get(docId) || existingByCanon.get(canonKey);
    const patch: Partial<FirestoreCollaboratorRecordDoc> = {};

    const localTrainees = pickAllVals(localSnapshot.traineeByPerson, group.keys);
    const localTrainee = localTrainees.reduce<TraineeProgressStore | undefined>(
      (acc, cur) => (acc ? mergeTraineeProgress(acc, cur) : cur),
      undefined
    );
    if (hasMeaningfulTrainee(localTrainee) && localTrainee) {
      if (!remote || !hasMeaningfulTrainee(remote.traineeProgress)) {
        patch.traineeProgress = localTrainee;
      } else {
        const mergedTrainee = mergeTraineeProgress(remote.traineeProgress, localTrainee);
        if (JSON.stringify(mergedTrainee) !== JSON.stringify(remote.traineeProgress)) {
          patch.traineeProgress = mergedTrainee;
        }
      }
    }

    const localRecs = pickAllVals(localSnapshot.reciclagemByPerson, group.keys);
    const localRec = localRecs.reduce<ReciclagemPersonProgress | undefined>(
      (acc, cur) => (acc ? mergeReciclagemProgress(acc, cur) : cur),
      undefined
    );
    if (hasMeaningfulReciclagem(localRec) && localRec) {
      if (!remote || !hasMeaningfulReciclagem(remote.reciclagemProgress)) {
        patch.reciclagemProgress = localRec;
      } else {
        const mergedRec = mergeReciclagemProgress(remote.reciclagemProgress, localRec);
        if (JSON.stringify(mergedRec) !== JSON.stringify(remote.reciclagemProgress)) {
          patch.reciclagemProgress = mergedRec;
        }
      }
    }

    const localTrilhas = pickAllVals(localSnapshot.trilhaData, group.keys);
    const localTrilha = localTrilhas.reduce<TrilhaStore | undefined>(
      (acc, cur) => (acc ? mergeTrilhaStore(acc, cur, ALL_TRILHA_ITEM_IDS) : cur),
      undefined
    );
    if (hasMeaningfulTrilha(localTrilha) && localTrilha) {
      if (!remote || !hasMeaningfulTrilha(remote.trilha)) {
        patch.trilha = localTrilha;
      } else {
        const mergedTrilha = mergeTrilhaStore(remote.trilha, localTrilha, ALL_TRILHA_ITEM_IDS);
        if (JSON.stringify(mergedTrilha) !== JSON.stringify(remote.trilha)) {
          patch.trilha = mergedTrilha;
        }
      }
    }

    const localCronos = pickAllVals(localSnapshot.cronoRecords, group.keys);
    const localCrono = localCronos.reduce<CronoRecord | null | undefined>(
      (acc, cur) => (acc ? mergeCronoRecords(acc, cur) : cur),
      undefined
    );
    if (hasMeaningfulCrono(localCrono) && localCrono) {
      if (!remote || !hasMeaningfulCrono(remote.crono)) {
        patch.crono = localCrono;
      } else {
        const mergedCrono = mergeCronoRecords(remote.crono, localCrono);
        if (mergedCrono && JSON.stringify(mergedCrono) !== JSON.stringify(remote.crono)) {
          patch.crono = mergedCrono;
        }
      }
    }

    const localComments = pickAllVals(localSnapshot.mentorshipComments, group.keys).flat();
    if (localComments.length > 0) {
      const mergedComments = mergeMentorshipComments(remote?.mentorshipComments || [], localComments);
      if (mergedComments.length > (remote?.mentorshipComments?.length || 0)) {
        patch.mentorshipComments = mergedComments;
      }
    }

    const localChats = pickAllVals(localSnapshot.mentorshipChats, group.keys).flat();
    if (localChats.length > 0) {
      const mergedChats = mergeMentorshipChats(remote?.mentorshipChats || [], localChats);
      if (mergedChats.length > (remote?.mentorshipChats?.length || 0)) {
        patch.mentorshipChats = mergedChats;
      }
    }

    const rawLocalEvals = pickAllVals(localSnapshot.simEvaluationsByPerson, group.keys).flat();
    const localEvals = filterValidEvaluations(rawLocalEvals);
    const remoteHasPhantoms = Boolean(
      remote?.simEvaluations?.some((ev) => isPhantomSeededEvaluation(ev))
    );
    if (remoteHasPhantoms || localEvals.length > 0) {
      const mergedEvals = mergeSimEvaluations(remote?.simEvaluations || [], localEvals);
      const cleanRemote = filterValidEvaluations(remote?.simEvaluations || []);
      if (
        remoteHasPhantoms ||
        !remote?.simEvaluations ||
        mergedEvals.length > cleanRemote.length
      ) {
        patch.simEvaluations = mergedEvals;
      }
    }

    const localCases = pickAllVals(localSnapshot.simRespondedCasesByPerson, group.keys).flat();
    if (localCases.length > 0) {
      const resetTs = Math.max(
        0,
        ...(pickAllVals(localSnapshot.simResetAtByPerson, group.keys) || []),
        localTrainee?.simResetAt || 0,
        remote?.traineeProgress?.simResetAt || 0
      );
      const mergedCases = mergePatientCaseLists(remote?.simRespondedCases || [], localCases, resetTs);
      const remoteCount = (remote?.simRespondedCases || []).length;
      const remoteMsgsTotal = (remote?.simRespondedCases || []).reduce(
        (acc, c) => acc + (c.msgs?.length || 0) + (c.notas?.length || 0),
        0
      );
      const mergedMsgsTotal = mergedCases.reduce(
        (acc, c) => acc + (c.msgs?.length || 0) + (c.notas?.length || 0),
        0
      );
      if (
        mergedCases.length > remoteCount ||
        mergedMsgsTotal > remoteMsgsTotal ||
        remote?.simRespondedCases === undefined
      ) {
        patch.simRespondedCases = mergedCases;
      }
    }

    if (isAdminUser) {
      const localMentor = pickAllVals(localSnapshot.mentorsByPerson, group.keys)[0];
      if (localMentor && (!remote || !remote.mentorName)) {
        patch.mentorName = localMentor;
      }
      const localSub = localSnapshot.teamSubsectors?.[canonKey];
      const memberDefaultSub = EQUIPE.find((m) => canonicalPersonKey(m.nome) === canonKey)?.subsetor;
      if (
        remote?.subsector &&
        memberDefaultSub &&
        settings?.teamSubsectors &&
        settings.teamSubsectors[group.displayName] &&
        !settings.teamSubsectors[canonKey] &&
        remote.subsector !== memberDefaultSub
      ) {
        patch.subsector = memberDefaultSub;
      } else if (localSub && (!remote || !remote.subsector)) {
        patch.subsector = localSub;
      }
    }

    if (Object.keys(patch).length > 0) {
      await saveCollaboratorRecordToFirestore(
        remote?.personName || group.displayName,
        patch,
        isAdminUser,
        activeSelfName
      );
    }
  }

  // Also scrub any phantom seeded 03/12 evaluations on Firestore records that weren't in localSnapshot
  for (const remote of records) {
    if (
      !isAdminUser &&
      canonicalPersonKey(remote.personName || remote.personId) !==
        canonicalPersonKey(activeSelfName)
    ) {
      continue;
    }
    if (byDocId.has(remote.personId)) continue;
    if (Array.isArray(remote.simEvaluations) && remote.simEvaluations.some(isPhantomSeededEvaluation)) {
      await saveCollaboratorRecordToFirestore(
        remote.personName || remote.personId,
        { simEvaluations: filterValidEvaluations(remote.simEvaluations) },
        isAdminUser,
        activeSelfName
      );
    }
  }
}
