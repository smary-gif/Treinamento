import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { canonicalPersonKey, TRILHA_STAGES } from './src/data/defaults';
import type { SharedPortalContent } from './src/types';
import {
  mergeCronoRecords,
  mergeMentorshipChats,
  mergeMentorshipComments,
  mergePatientCaseLists,
  mergeReciclagemProgress,
  mergeSimEvaluations,
  mergeTraineeProgress,
  mergeTrilhaStore,
} from './src/utils/persistenceMerge';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SHARED_MEDIA_DIR = path.resolve(__dirname, 'public', 'shared-media');
const SHARED_CONTENT_FILE = path.join(SHARED_MEDIA_DIR, 'portal-content.json');

const PORT = Number(process.env.PORT) || 3000;
const MODEL = 'gemini-4-hydrogen';
const FALLBACK_LITE_MODEL = 'gemini-3.1-flash-lite';

function isTransientGeminiError(err: unknown): boolean {
  const anyErr = err as { status?: number; message?: string };
  const msg = String(anyErr?.message || '');
  const status = Number(anyErr?.status || 0);
  return (
    status === 503 ||
    status === 429 ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('RESOURCE_EXHAUSTED')
  );
}

async function generateWithRetryAndFallback(
  ai: GoogleGenAI,
  params: {
    contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
    config?: Record<string, unknown>;
  },
  allowLiteFallback = true
) {
  const baseConfig = params.config || {};
  try {
    return await ai.models.generateContent({
      model: MODEL,
      contents: params.contents,
      config: baseConfig as never,
    });
  } catch (firstErr) {
    if (!isTransientGeminiError(firstErr)) throw firstErr;
    await new Promise((r) => setTimeout(r, 550));
    try {
      return await ai.models.generateContent({
        model: MODEL,
        contents: params.contents,
        config: baseConfig as never,
      });
    } catch (secondErr) {
      if (!allowLiteFallback || !isTransientGeminiError(secondErr)) throw secondErr;
      const liteConfig: Record<string, unknown> = { ...baseConfig };
      if (liteConfig.thinkingConfig) {
        liteConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
      }
      return await ai.models.generateContent({
        model: FALLBACK_LITE_MODEL,
        contents: params.contents,
        config: liteConfig as never,
      });
    }
  }
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractApiError(err: unknown): { status: number; message: string } {
  const anyErr = err as { status?: number; message?: string };
  const rawMsg = String(anyErr?.message || 'Erro ao consultar a API do Gemini.');
  let parsedMsg = rawMsg;
  let parsedStatus = typeof anyErr?.status === 'number' && anyErr.status >= 400 ? anyErr.status : 500;
  try {
    if (rawMsg.trim().startsWith('{')) {
      const json = JSON.parse(rawMsg) as { error?: { code?: number; message?: string; status?: string } };
      if (json.error?.code) parsedStatus = json.error.code;
      if (json.error?.message) parsedMsg = json.error.message;
    }
  } catch {
    // keep raw message
  }

  if (rawMsg.includes('API_KEY_INVALID') || parsedStatus === 400) {
    return { status: 400, message: 'Chave da API Gemini inválida. Verifique em Settings > Secrets.' };
  }
  if (rawMsg.includes('PERMISSION_DENIED') || parsedStatus === 403) {
    return { status: 403, message: 'Permissão negada na API Gemini. Verifique a chave em Settings > Secrets.' };
  }
  if (rawMsg.includes('RESOURCE_EXHAUSTED') || parsedStatus === 429) {
    return { status: 429, message: 'Limite de requisições atingido na API Gemini. Tente novamente em instantes ou use o Roteiro Padrão.' };
  }
  if (rawMsg.includes('UNAVAILABLE') || rawMsg.includes('high demand') || parsedStatus === 503) {
    return { status: 503, message: 'IA Gemini temporariamente sobrecarregada. Resposta seguirá pelo Roteiro Padrão ou tente novamente em instantes.' };
  }
  if (rawMsg.includes('NOT_FOUND') || parsedStatus === 404) {
    return { status: 404, message: 'Modelo de IA indisponível no momento. Utilize o modo Roteiro Padrão.' };
  }
  return { status: parsedStatus, message: parsedMsg };
}

function computeAppVersion(): string {
  const roots = [
    path.resolve(__dirname, 'src'),
    path.resolve(__dirname, 'index.html'),
    path.resolve(__dirname, 'dist', 'index.html'),
  ];
  let maxMtime = 0;
  let count = 0;
  const walk = (target: string) => {
    try {
      const st = fs.statSync(target);
      if (st.isDirectory()) {
        for (const entry of fs.readdirSync(target)) {
          walk(path.join(target, entry));
        }
      } else {
        count++;
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      }
    } catch {
      // ignore missing paths
    }
  };
  roots.forEach(walk);
  return `${Math.round(maxMtime)}-${count}`;
}

async function startServer() {
  fs.mkdirSync(SHARED_MEDIA_DIR, { recursive: true });
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use('/shared-media', express.static(SHARED_MEDIA_DIR));

  app.get('/api/app-version', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ version: computeAppVersion() });
  });

  app.get('/api/ai/status', (_req: Request, res: Response) => {
    const ai = getAiClient();
    res.json({ configured: Boolean(ai) });
  });

  const cleanEnvVal = (raw: string | undefined): string =>
    (raw || '').trim().replace(/^["']+|["']+$/g, '').trim();

  const DEFAULT_FIREBASE_CONFIG = {
    authDomain: 'gen-lang-client-0095658311.firebaseapp.com',
    projectId: 'gen-lang-client-0095658311',
    storageBucket: 'gen-lang-client-0095658311.firebasestorage.app',
    messagingSenderId: '54395473467',
    appId: '1:54395473467:web:7898264b116f0a7624561e',
  };

  const readFirebaseEnvConfig = () => {
    const rawApiKey = cleanEnvVal(process.env.FIREBASE_API_KEY);
    if (!rawApiKey || rawApiKey === 'MY_FIREBASE_API_KEY') {
      return {
        config: null,
        issueCode: 'MISSING_API_KEY' as const,
        issueMessage:
          'Configure a chave FIREBASE_API_KEY (começando com AIza...) em Settings > Secrets para ativar o Login com Google.',
      };
    }

    if (!/^AIza[0-9A-Za-z_-]{20,}$/.test(rawApiKey)) {
      return {
        config: null,
        issueCode: 'INVALID_API_KEY_FORMAT' as const,
        issueMessage:
          'O valor salvo em FIREBASE_API_KEY em Settings > Secrets não é uma chave de API do Google válida (deve começar com "AIza..."). Corrija a chave em Settings > Secrets.',
      };
    }

    const rawDomain = cleanEnvVal(process.env.FIREBASE_AUTH_DOMAIN)
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '');
    const authDomain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(rawDomain)
      ? rawDomain
      : DEFAULT_FIREBASE_CONFIG.authDomain;

    const rawProjectId = cleanEnvVal(process.env.FIREBASE_PROJECT_ID);
    const projectId = /^[a-z0-9-]{4,}$/.test(rawProjectId)
      ? rawProjectId
      : DEFAULT_FIREBASE_CONFIG.projectId;

    const rawStorageBucket = cleanEnvVal(process.env.FIREBASE_STORAGE_BUCKET);
    const storageBucket = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(rawStorageBucket)
      ? rawStorageBucket
      : DEFAULT_FIREBASE_CONFIG.storageBucket;

    const rawSenderId = cleanEnvVal(process.env.FIREBASE_MESSAGING_SENDER_ID);
    const messagingSenderId = /^\d{6,}$/.test(rawSenderId)
      ? rawSenderId
      : DEFAULT_FIREBASE_CONFIG.messagingSenderId;

    const rawAppId = cleanEnvVal(process.env.FIREBASE_APP_ID);
    const appId = /^1:\d+:web:[a-f0-9]+$/i.test(rawAppId)
      ? rawAppId
      : DEFAULT_FIREBASE_CONFIG.appId;

    return {
      config: {
        apiKey: rawApiKey,
        authDomain,
        projectId,
        storageBucket,
        messagingSenderId,
        appId,
      },
      issueCode: null,
      issueMessage: null,
    };
  };

  const resolveActiveFirebaseConfig = () => {
    const envResult = readFirebaseEnvConfig();
    if (envResult.config) {
      return {
        configured: true as const,
        source: 'env' as const,
        config: envResult.config,
        issueCode: null,
        issueMessage: null,
      };
    }

    const localCfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(localCfgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(localCfgPath, 'utf-8')) as {
          apiKey?: string;
          authDomain?: string;
          projectId?: string;
          storageBucket?: string;
          messagingSenderId?: string;
          appId?: string;
        };
        if (parsed.apiKey && /^AIza[0-9A-Za-z_-]{20,}$/.test(parsed.apiKey)) {
          return {
            configured: true as const,
            source: 'local-config' as const,
            config: {
              apiKey: parsed.apiKey,
              authDomain: parsed.authDomain || DEFAULT_FIREBASE_CONFIG.authDomain,
              projectId: parsed.projectId || DEFAULT_FIREBASE_CONFIG.projectId,
              storageBucket: parsed.storageBucket || DEFAULT_FIREBASE_CONFIG.storageBucket,
              messagingSenderId:
                parsed.messagingSenderId || DEFAULT_FIREBASE_CONFIG.messagingSenderId,
              appId: parsed.appId || DEFAULT_FIREBASE_CONFIG.appId,
            },
            issueCode: null,
            issueMessage: null,
          };
        }
      } catch {
        // fall through to unconfigured response
      }
    }

    return {
      configured: false as const,
      source: 'none' as const,
      config: null,
      issueCode: envResult.issueCode,
      issueMessage: envResult.issueMessage,
    };
  };

  app.get('/api/auth/firebase-config', (_req: Request, res: Response) => {
    const resolved = resolveActiveFirebaseConfig();
    res.json({
      configured: resolved.configured,
      config: resolved.config,
      ...(resolved.issueCode ? { issueCode: resolved.issueCode, issueMessage: resolved.issueMessage } : {}),
    });
  });

  app.get('/api/auth/diagnose', async (req: Request, res: Response) => {
    const resolved = resolveActiveFirebaseConfig();
    const cfg = resolved.config;
    if (!cfg) {
      res.json({
        configured: false,
        ok: false,
        reason: resolved.issueCode,
        message: resolved.issueMessage,
      });
      return;
    }

    const checks = {
      source: resolved.source,
      apiKeyStartsWithAIza: /^AIza[0-9A-Za-z_-]{20,}$/.test(cfg.apiKey),
      apiKeyHasSpaces: /\s/.test(cfg.apiKey),
      authDomainValid: /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cfg.authDomain),
      projectIdValid: /^[a-z0-9-]+$/.test(cfg.projectId),
      appIdValid: /^1:\d+:web:[a-f0-9]+$/i.test(cfg.appId),
    };

    const originHeader =
      (typeof req.headers.origin === 'string' && req.headers.origin) ||
      (typeof req.headers.referer === 'string' && req.headers.referer) ||
      `https://${cfg.authDomain}/`;

    let identityStatus = 0;
    let identityReason = '';
    let authorizedDomains: string[] = [];
    try {
      const resp = await fetch(
        `https://www.googleapis.com/identitytoolkit/v3/relyingparty/getProjectConfig?key=${encodeURIComponent(cfg.apiKey)}`,
        {
          headers: {
            Referer: originHeader,
          },
        }
      );
      identityStatus = resp.status;
      const body = (await resp.json().catch(() => ({}))) as {
        authorizedDomains?: string[];
        error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
      };
      if (resp.ok) {
        authorizedDomains = Array.isArray(body.authorizedDomains) ? body.authorizedDomains : [];
      } else {
        identityReason =
          body.error?.errors?.[0]?.reason || body.error?.message || `HTTP_${resp.status}`;
      }
    } catch (err) {
      identityReason = err instanceof Error ? err.message : 'FETCH_ERROR';
    }

    res.json({
      configured: true,
      ok: identityStatus === 200 && checks.apiKeyStartsWithAIza && checks.authDomainValid && checks.appIdValid,
      checks,
      identityStatus,
      identityReason,
      authorizedDomainsCount: authorizedDomains.length,
      currentHostAuthorized: authorizedDomains.some((d) =>
        originHeader.includes(d)
      ),
    });
  });

  app.get('/api/shared/content', (_req: Request, res: Response) => {
    try {
      if (!fs.existsSync(SHARED_CONTENT_FILE)) {
        res.json({});
        return;
      }
      const raw = fs.readFileSync(SHARED_CONTENT_FILE, 'utf-8');
      res.json(JSON.parse(raw));
    } catch {
      res.json({});
    }
  });

  app.post('/api/shared/content', (req: Request, res: Response) => {
    try {
      fs.mkdirSync(SHARED_MEDIA_DIR, { recursive: true });
      const existing = fs.existsSync(SHARED_CONTENT_FILE)
        ? (JSON.parse(fs.readFileSync(SHARED_CONTENT_FILE, 'utf-8')) as SharedPortalContent)
        : ({} as SharedPortalContent);
      const incoming = (req.body || {}) as SharedPortalContent;

      const merged: SharedPortalContent = {
        ...existing,
        ...incoming,
        updatedAt: Date.now(),
      };

      const mergeFlatRecord = <T>(
        prevRec?: Record<string, T>,
        nextRec?: Record<string, T>
      ): Record<string, T> | undefined => {
        if (!prevRec && !nextRec) return undefined;
        return { ...(prevRec || {}), ...(nextRec || {}) };
      };

      const mergeResetMap = mergeFlatRecord(existing.simResetAtByPerson, incoming.simResetAtByPerson);
      if (mergeResetMap) merged.simResetAtByPerson = mergeResetMap;

      const findCanonicalEntries = <T>(
        rec: Record<string, T> | undefined,
        personKey: string
      ): Array<[string, T]> => {
        if (!rec) return [];
        const canon = canonicalPersonKey(personKey);
        return Object.entries(rec).filter(
          ([k, v]) => v !== undefined && (k === personKey || (canon && canonicalPersonKey(k) === canon))
        );
      };

      const mergePersonMap = <T>(
        prevMap: Record<string, T> | undefined,
        nextMap: Record<string, T> | undefined,
        mergeFn: (a: T | undefined, b: T, personName: string) => T
      ): Record<string, T> | undefined => {
        if (!prevMap && !nextMap) return undefined;
        const out: Record<string, T> = { ...(prevMap || {}) };
        if (nextMap) {
          for (const [person, val] of Object.entries(nextMap)) {
            if (val === undefined) continue;
            const canon = canonicalPersonKey(person);
            const matchedPrevKey =
              Object.keys(out).find((k) => k === person || (canon && canonicalPersonKey(k) === canon)) ||
              person;
            out[matchedPrevKey] = mergeFn(out[matchedPrevKey], val, matchedPrevKey);
          }
        }
        return out;
      };

      const subMap = mergeFlatRecord(existing.teamSubsectors, incoming.teamSubsectors);
      if (subMap) merged.teamSubsectors = subMap;
      const opsMap = mergeFlatRecord(existing.opsAccessOverrides, incoming.opsAccessOverrides);
      if (opsMap) merged.opsAccessOverrides = opsMap;
      const recLockMap = mergeFlatRecord(existing.reciclagemAccessOverrides, incoming.reciclagemAccessOverrides);
      if (recLockMap) merged.reciclagemAccessOverrides = recLockMap;
      const recSimLockMap = mergeFlatRecord(existing.recSimAccessOverrides, incoming.recSimAccessOverrides);
      if (recSimLockMap) merged.recSimAccessOverrides = recSimLockMap;
      const mentorMap = mergeFlatRecord(existing.mentorsByPerson, incoming.mentorsByPerson);
      if (mentorMap) merged.mentorsByPerson = mentorMap;

      const allTrilhaItemIds = TRILHA_STAGES.flatMap((s) => s.items.map(([id]) => id));
      const mergedTrilha = mergePersonMap(existing.trilhaData, incoming.trilhaData, (a, b) =>
        mergeTrilhaStore(a, b, allTrilhaItemIds)
      );
      if (mergedTrilha) merged.trilhaData = mergedTrilha;

      const mergedTrainee = mergePersonMap(existing.traineeByPerson, incoming.traineeByPerson, (a, b) =>
        mergeTraineeProgress(a, b)
      );
      if (mergedTrainee) merged.traineeByPerson = mergedTrainee;

      const mergedRec = mergePersonMap(existing.reciclagemByPerson, incoming.reciclagemByPerson, (a, b) =>
        mergeReciclagemProgress(a, b)
      );
      if (mergedRec) merged.reciclagemByPerson = mergedRec;

      const mergedCrono = mergePersonMap(existing.cronoRecords, incoming.cronoRecords, (a, b) =>
        mergeCronoRecords(a, b) || b
      );
      if (mergedCrono) merged.cronoRecords = mergedCrono;

      const mergedComments = mergePersonMap(existing.mentorshipComments, incoming.mentorshipComments, (a, b) =>
        mergeMentorshipComments(a, b)
      );
      if (mergedComments) merged.mentorshipComments = mergedComments;

      const mergedChats = mergePersonMap(existing.mentorshipChats, incoming.mentorshipChats, (a, b) =>
        mergeMentorshipChats(a, b)
      );
      if (mergedChats) merged.mentorshipChats = mergedChats;

      const mergedEvals = mergePersonMap(existing.simEvaluationsByPerson, incoming.simEvaluationsByPerson, (a, b) =>
        mergeSimEvaluations(a, b)
      );
      if (mergedEvals) merged.simEvaluationsByPerson = mergedEvals;

      const mergedCases = mergePersonMap(
        existing.simRespondedCasesByPerson,
        incoming.simRespondedCasesByPerson,
        (a, b, personName) => {
          const resetEntries = findCanonicalEntries(merged.simResetAtByPerson, personName);
          const traineeEntries = findCanonicalEntries(merged.traineeByPerson, personName);
          const resetAt = Math.max(
            0,
            ...resetEntries.map(([, ts]) => ts || 0),
            ...traineeEntries.map(([, tr]) => tr?.simResetAt || 0)
          );
          const explicitResetNow =
            Array.isArray(b) &&
            b.length === 0 &&
            findCanonicalEntries(incoming.simResetAtByPerson, personName).length > 0;
          if (explicitResetNow) {
            return [];
          }
          return mergePatientCaseLists(a || [], Array.isArray(b) ? b : [], resetAt);
        }
      );
      if (mergedCases) merged.simRespondedCasesByPerson = mergedCases;

      const hasIncomingCustom = Array.isArray(incoming.customCollaborators);
      const prevCustom = Array.isArray(existing.customCollaborators) ? existing.customCollaborators : [];
      const nextCustom = hasIncomingCustom ? incoming.customCollaborators! : prevCustom;
      if (hasIncomingCustom || prevCustom.length) {
        merged.customCollaborators = Array.from(new Set(nextCustom));
      }

      const tmpFile = `${SHARED_CONTENT_FILE}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(merged, null, 2), 'utf-8');
      fs.renameSync(tmpFile, SHARED_CONTENT_FILE);
      res.json(merged);
    } catch {
      res.status(500).json({ error: 'Não foi possível salvar os conteúdos compartilhados no servidor.' });
    }
  });

  app.post('/api/shared/audio', (req: Request, res: Response) => {
    const { sceneId, audioBase64, mimeType } = req.body as {
      sceneId?: string;
      audioBase64?: string;
      mimeType?: string;
    };

    if (!audioBase64 || typeof audioBase64 !== 'string') {
      res.status(400).json({ error: 'Áudio não enviado.' });
      return;
    }

    const safeId = String(sceneId || 'geral')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40);
    const cleanMime = typeof mimeType === 'string' ? mimeType.split(';')[0].toLowerCase() : 'audio/webm';
    const extMap: Record<string, string> = {
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/wave': 'wav',
      'audio/x-wav': 'wav',
      'audio/ogg': 'ogg',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/aac': 'aac',
      'audio/webm': 'webm',
    };
    const ext = extMap[cleanMime] || 'webm';
    const fileName = `${safeId}-${Date.now()}.${ext}`;
    const targetPath = path.join(SHARED_MEDIA_DIR, fileName);

    try {
      fs.mkdirSync(SHARED_MEDIA_DIR, { recursive: true });
      const buffer = Buffer.from(audioBase64, 'base64');
      fs.writeFileSync(targetPath, buffer);
      res.json({ url: `/shared-media/${fileName}`, fileName });
    } catch {
      res.status(500).json({ error: 'Falha ao salvar o arquivo de áudio no servidor.' });
    }
  });

  app.delete('/api/shared/audio/:fileName', (req: Request, res: Response) => {
    const rawName = path.basename(String(req.params.fileName || ''));
    if (!rawName || rawName === 'portal-content.json') {
      res.status(400).json({ error: 'Arquivo inválido.' });
      return;
    }
    const targetPath = path.join(SHARED_MEDIA_DIR, rawName);
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Erro ao remover o arquivo.' });
    }
  });

  app.post('/api/ai/patient-reply', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor. Ative o modo Roteiro Offline ou configure a chave em Settings > Secrets.',
      });
      return;
    }

    const { patient, history, phaseText, customRulesText } = req.body as {
      patient?: {
        nome: string;
        isMed?: boolean;
        key: string;
        dept: string;
        data: string;
        hora: string;
        medico: string;
        scenarioDesc: string;
        origem?: string;
        nivel?: string;
        atend?: string;
        status?: string;
      };
      history?: Array<{ from: string; text: string }>;
      phaseText?: string;
      customRulesText?: string;
    };

    if (!patient || !Array.isArray(history)) {
      res.status(400).json({ error: 'Dados da conversa inválidos.' });
      return;
    }

    const who = patient.isMed ? '[Médico(a)] ' : '[Paciente] ';
    const convo = history
      .filter((m) => m.from !== 'evt')
      .slice(-16)
      .map((m) => {
        if (m.from === 'pac') return `${who}${m.text}`;
        if (m.from === 'op') return `[Atendente] ${m.text}`;
        return `[Sistema - mensagem automática] ${m.text}`;
      })
      .join('\n');

    const role = patient.isMed
      ? 'Você interpreta um(a) MÉDICO(A) FICTÍCIO(A) que atende por telemedicina e fala com a equipe de suporte da clínica pelo chat.'
      : patient.origem === 'Reclame Aqui'
        ? 'Você interpreta um PACIENTE FICTÍCIO exigente com reclamação aberta ou iminente no Reclame Aqui, cobrando solução concreta, prazos reais e postura firme no atendimento pelo WhatsApp.'
        : 'Você interpreta um PACIENTE FICTÍCIO de uma clínica de telemedicina, conversando pelo WhatsApp com a equipe de atendimento.';

    const nfNonInsistenceRule =
      '\nREGRA DE NOTA FISCAL: Se a atendente pedir seus dados (Nome, CPF, E-mail, Endereço, CEP) antes de explicar a nota, informe os dados e pergunte se vem uma nota de R$ 50 ou duas notas. Assim que a atendente explicar que o médico emite uma Nota Fiscal de R$ 45,00 e a ClickCannabis emite uma Nota Fiscal de R$ 5,00 (ou enviar as duas notas), NÃO insista nem conteste; aceite imediatamente com educação, envie os dados se ainda não enviou e agradeça encerrando.';

    const realismRule = !patient.isMed
      ? '\nREGRA DE REALISMO DO PACIENTE (CRÍTICA): Você é um paciente comum conversando no WhatsApp e NÃO conhece sistemas, fluxos internos nem atalhos da clínica. NUNCA cite nem peça termos internos como "nota interna", "Pipeline", "CRM", "ClickChat", "ClickAgendamento", "Negociação", "Intervenção", "Trello", "Slack", "#receitas-pendentes", "Solicitação Aberta", "Liderança", "Pós-vendas → Recorrência", nomes de funcionários internos (Gabriela, Bianca, Brenda, Michele, Lya, Fanie, Katlen, Stephanye) ou comandos com barra (/devido, /importante, /confirmacao, /acesso, /aguarde, /sem receita, /24 horas, /site fora). Fale sempre como um cliente comum ("meu atendimento", "meu cadastro", "nova cobrança", "equipe responsável"); a atendente é quem deve te auxiliar e explicar o que precisa.'
      : '';

    const recognitionRules =
      '\nANÁLISE SEMÂNTICA OBRIGATÓRIA DA ÚLTIMA RESPOSTA DA ATENDENTE (CRÍTICA):' +
      '\n1) Identifique exatamente qual foi a pergunta, dúvida ou solicitação apresentada pelo paciente/médico na conversa.' +
      '\n2) Reconheça respostas válidas MESMO quando a atendente usar palavras ou construção de frase diferentes do roteiro padrão, DESDE QUE apresente orientação, esclarecimento, regra ou encaminhamento coerente e pertinente à dúvida (inclusive se ela terminar a explicação com uma pergunta educada).' +
      '\n3) DISTINÇÃO ENTRE PERGUNTA OPERACIONAL LEGÍTIMA vs. ECO DA PERGUNTA (MUITO IMPORTANTE):' +
      '\n   - Se a atendente fizer uma PERGUNTA OPERACIONAL LEGÍTIMA para conduzir o atendimento (ex.: "Gostaria de reagendar para qual dia e horário?", "Qual é o seu CPF e nome completo?", "Pode mandar print do erro ou foto do frasco?", "Você já preencheu a anamnese?", "Consegue testar pelo celular?") OU uma pergunta educada de fechamento após já ter respondido ("Ajudo em algo mais?", "Mais alguma dúvida?", "Ficou tudo claro?"), ISSO NÃO É ECO (defina isEchoOrQuestionOnly = false). Em "reply", RESPONDA naturalmente à pergunta que ela fez (ex.: se for fechamento após explicação, diga "Não, era só isso mesmo! Muito obrigado!"; se pedir dia/horário/dados, informe naturalmente e mantenha eventuais dúvidas ainda não respondidas). NUNCA acuse que ela "não respondeu" ou "repetiu a pergunta" quando ela fez uma pergunta de atendimento ou de encerramento.' +
      '\n   - SOMENTE defina isEchoOrQuestionOnly = true quando a atendente literalmente repetir, copiar, reformular a própria pergunta do paciente sem avançar o atendimento, enviar apenas saudação/despedida vazia ("ok", "vou ver", "qualquer dúvida estou à disposição") quando ainda há dúvida aberta sem resposta, mandar texto aleatório sem sentido ou responder assunto totalmente desconexo. Nesses casos (isEchoOrQuestionOnly = true), answeredDemand = false, isClosing = false e NUNCA agradeça; cobre a orientação objetiva.' +
      '\n4) REJEITE RESPOSTAS ERRADAS DE PROTOCOLO: Se enviar link do Google Meet sem proibição, trocar e-mail sem pedir CPF/nome do titular, liberar receita sem assinatura, dar falta antes dos 5 minutos ou com médico atrasado, ou indicar dosagem em gotas no chat: answeredDemand = false, isEchoOrQuestionOnly = false, isClosing = false, e questione com naturalidade.' +
      '\n5) Defina answeredDemand = true e isClosing = true SOMENTE quando a atendente tiver efetivamente respondido, orientado ou encaminhado de maneira coerente e suficiente todas as dúvidas abertas (inclusive ao responder a "Ajudo em algo mais?" após já ter resolvido o caso).';

    const extraProtocolRules =
      '\nREGRA DE CONVERSA FLUIDA: VOCÊ nunca deve ensinar ou recitar as regras da clínica no lugar da atendente. Apenas traga sua dúvida de forma natural e reaja ao que ela respondeu.' +
      '\nREGRA DE POSOLOGIA/ORÇAMENTO: Se a atendente explicar que não indica dosagem ali e encaminhar para a equipe responsável (ou avaliação do médico), aceite e agradeça (answeredDemand = true, isClosing = true).' +
      '\nREGRA DE REAGENDAMENTO (2H): Reagendamento sem custo exige aviso ANTES das 2 horas de antecedência; se pedir depois (< 2h ou após o horário), conta como falta.';

    const extraBehavioral =
      (patient.nivel === 'Avançado (Reciclagem)'
        ? '\nNível do caso: DIFÍCIL (Reciclagem) — questione com naturalidade se a atendente não explicar o porquê ou pular etapas; só aceite quando ela conduzir e explicar de verdade.'
        : patient.origem === 'Reclame Aqui'
          ? '\nCanal/Origem: RECLAME AQUI — seja direto e firme; só acalme e aceite quando a atendente demonstrar que checou seu histórico, explicou com empatia e deu solução/prazo real.'
          : '') +
      realismRule +
      nfNonInsistenceRule +
      recognitionRules +
      extraProtocolRules;

    const prompt = `${role} Isto é um treinamento corporativo de atendentes. Analise a conversa e responda em JSON estruturado.
Em "reply", escreva SOMENTE a próxima mensagem ${patient.isMed ? 'do(a) médico(a)' : 'do paciente'}: 1 ou 2 frases curtas, português do Brasil, tom natural de WhatsApp, sem aspas e sem prefixo. Nunca saia do personagem.

Nome: ${patient.nome}.${
      patient.isMed
        ? ''
        : patient.key === 'solicitacoes'
          ? ` Quer fazer uma solicitação ao médico ${patient.medico}.`
          : patient.key === 'agendamento'
            ? ' Pagamento aprovado e aguardando contato para agendar a consulta (ainda sem data/horário definido).'
            : ` Consulta hoje (${patient.data}) às ${patient.hora} com ${patient.medico}.`
    }
Setor: ${patient.dept} | Status consulta: ${patient.status || 'Em andamento'} | Atendimento: ${patient.atend || 'Em Atendimento'}.
Perfil e situação: ${patient.scenarioDesc}${extraBehavioral}${customRulesText ? `\nCritérios do Roteiro Padrão:\n${customRulesText}` : ''}${phaseText ? `\nMomento atual: ${phaseText}` : ''}

Conversa até agora:
${convo}`;

    try {
      const response = await generateWithRetryAndFallback(ai, {
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: {
                type: Type.STRING,
                description: 'Próxima mensagem natural curta do paciente ou médico em português do Brasil.',
              },
              answeredDemand: {
                type: Type.BOOLEAN,
                description: 'True apenas se a atendente respondeu de forma coerente e pertinente à dúvida apresentada (mesmo com outras palavras). False se repetiu a pergunta, fugiu do assunto, deu resposta errada ou não esclareceu.',
              },
              isEchoOrQuestionOnly: {
                type: Type.BOOLEAN,
                description: 'True se a atendente apenas repetiu, copiou ou reformulou a pergunta do paciente ou devolveu outra pergunta sem responder/orientar.',
              },
              isClosing: {
                type: Type.BOOLEAN,
                description: 'True somente se answeredDemand for true e todas as dúvidas do caso estiverem esclarecidas/solucionadas.',
              },
            },
            required: ['reply', 'answeredDemand', 'isEchoOrQuestionOnly', 'isClosing'],
          },
        },
      });
      const rawText = (response.text || '{}').trim();
      let parsed: {
        reply?: string;
        answeredDemand?: boolean;
        isEchoOrQuestionOnly?: boolean;
        isClosing?: boolean;
      } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = {
          reply: rawText.replace(/^\s*\[?(Paciente|Médico\(a\))\]?:?\s*/i, '').trim(),
          answeredDemand: false,
          isEchoOrQuestionOnly: false,
          isClosing: false,
        };
      }
      const reply = String(parsed.reply || '')
        .replace(/^\s*\[?(Paciente|Médico\(a\))\]?:?\s*/i, '')
        .trim();
      const isEcho = Boolean(parsed.isEchoOrQuestionOnly);
      const answeredDemand = isEcho ? false : Boolean(parsed.answeredDemand);
      const isClosing = answeredDemand && !isEcho ? Boolean(parsed.isClosing) : false;

      res.json({
        reply,
        answeredDemand,
        isEchoOrQuestionOnly: isEcho,
        isClosing,
      });
    } catch (err) {
      const parsed = extractApiError(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/ai/coach', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor. Configure a chave em Settings > Secrets para usar o Guia IA.',
      });
      return;
    }

    const { question, currentStep, subsetoresText, rulesText, shortcutsText } = req.body as {
      question?: string;
      currentStep?: string;
      subsetoresText?: string;
      rulesText?: string;
      shortcutsText?: string;
    };

    if (!question || !question.trim()) {
      res.status(400).json({ error: 'Pergunta vazia.' });
      return;
    }

    const prompt = `Você é o Guia IA de um programa de treinamento corporativo intensivo (Trainee de 3 dias, do nível básico ao avançado) para atendentes de uma clínica de telemedicina. Responda em português do Brasil, em no máximo 3 frases curtas, de forma direta, firme e prática. Todos os dados do treino são fictícios.

Passo atual do treino: ${currentStep || 'treino livre'}

Passo a passo dos subsetores:
${subsetoresText || ''}

Regras do setor de Confirmação:
${rulesText || ''}

Atalhos de mensagem:
${shortcutsText || ''}

Pergunta da pessoa em treinamento: ${question.trim()}`;

    try {
      const response = await generateWithRetryAndFallback(ai, {
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      res.json({ answer: (response.text || '').trim() });
    } catch (err) {
      const parsed = extractApiError(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/ai/evaluate-case', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor para avaliação por IA.',
      });
      return;
    }

    const { patient, messages, notes, atendStatus, dept, customRulesText } = req.body as {
      patient?: { nome: string; dept: string; scenarioDesc: string; status: string; isMed?: boolean; manualScheduled?: boolean };
      messages?: Array<{ from: string; text: string; label?: string; seeded?: boolean }>;
      notes?: Array<{ tipo: string; text: string }>;
      atendStatus?: string;
      dept?: string;
      customRulesText?: string;
    };

    if (!patient || !Array.isArray(messages)) {
      res.status(400).json({ error: 'Dados do caso incompletos.' });
      return;
    }

    const transcript = messages
      .map((m) => {
        const tag =
          m.from === 'op'
            ? m.seeded
              ? '[Equipe anterior (pré-conversa)]'
              : '[Colaboradora avaliada]'
            : m.from === 'pac'
              ? patient.isMed
                ? '[Médico(a)]'
                : '[Paciente]'
              : `[${m.from}]`;
        return `${tag}${m.label ? ` (${m.label})` : ''}: ${m.text}`;
      })
      .join('\n');
    const notesText = (notes || []).map((n) => `- (${n.tipo}) ${n.text}`).join('\n') || 'Nenhuma nota registrada.';

    const prompt = `Você é uma instrutora rigorosa e justa de treinamento corporativo (ClickCannabis · Padrão Trainee Hard). Avalie o atendimento simulado abaixo analisando o CONTEXTO COMPLETO DA CONVERSA e especialmente as mensagens de [Colaboradora avaliada].

CRITÉRIOS OBRIGATÓRIOS DE RECONHECIMENTO E AVALIAÇÃO:
1. Identifique a pergunta, dúvida ou solicitação apresentada pelo paciente/médico fictício.
2. Reconheça e considere integralmente as respostas da colaboradora MESMO quando ela usar construção de frase diferente da esperada no roteiro padrão, ou quando responder em mais de um turno (ex.: primeiro pergunta dia/horário/dados e depois explica a regra), desde que a explicação, orientação, regra ou encaminhamento ao longo da conversa seja coerente, correto e pertinente à dúvida. Perguntas operacionais legítimas (como pedir dia/horário, CPF, print, foto) NÃO são eco nem repetição.
3. NÃO classifique como respondido nem como resolvido (answeredPassed = false, solvedPassed = false, isEchoOrCopyDetected = true) APENAS quando a colaboradora:
   - Apenas repetir, copiar ou reformular a pergunta do paciente (mesmo usando as mesmas palavras-chave do cenário) sem apresentar resposta efetiva nem pergunta operacional útil;
   - Enviar apenas saudação, confirmação vaga ("vou verificar", "ok") ou despedida sem responder a dúvida;
   - Apresentar resposta sem relação com o assunto ou que não esclareça a dúvida apresentada até o fim da conversa;
   - Violar regras clínicas/operacionais: enviar Google Meet fora da sala oficial, indicar dosagem em gotas no chat, liberar receita sem assinatura, trocar e-mail sem CPF/titular, autorizar falta antes de 5 min ou com médico atrasado, ou vazar jargão interno ("pipeline", "nota interna", "/atalho" cru, "ClickChat", "Trello").
4. Normas de referência:
   - Regra 2h: reagendamento sem custo só antes de 2h de antecedência; depois (< 2h ou após horário) é falta (/devido na 1ª consulta ou Pós-vendas no retorno). Tolerância: 5 min.
   - Confirmação: confirmar presença (/confirmacao), link 10 min antes (/acesso, /aguarde, /aguarde2, /faltou).
   - Nota Fiscal: split 2 notas (R$ 45 médico + R$ 5 ClickCannabis).
   - Flores in natura: não prescreve (só óleos, gomas e soft gels).
   - Orçamento pós-receita / Posologia: encaminhar para Pós-vendas / Receita e orçamento (jamais indicar gotas no chat).
   - Anamnese: obrigatória antes da consulta. Laudo/prontuário: se não emite laudo diretamente, orientar abertura de solicitação de prontuário médico (comprova o que foi relatado em consulta para trabalho/CNH/perícia; prazo padrão 5 dias úteis). Validade de receita / retorno: 6 meses (180 dias). Exames: solicitação aberta (3 dias úteis).

Setor original: ${patient.dept} | Setor atual: ${dept || patient.dept} | Status consulta: ${patient.status} | Status atendimento: ${atendStatus || 'Em Atendimento'} | Agendado manualmente no CRM: ${patient.manualScheduled ? 'Sim' : 'Não'}
Cenário: ${patient.scenarioDesc}${customRulesText ? `\nRegras adicionais do Roteiro Padrão:\n${customRulesText}` : ''}

Transcrição:
${transcript}

Notas internas:
${notesText}

Pontue rigorosamente:
- answeredScore (0 a 35): "Respondeu o que foi perguntado" (passed=true apenas se >= 28 e respondeu de fato todas as dúvidas sem repetir/copiar pergunta e sem erro de protocolo).
- solvedScore (0 a 30): "Caso do paciente solucionado" (passed=true apenas se >= 22, answeredPassed=true e o problema foi efetivamente resolvido/encaminhado e concluído sem pendência aberta).
- clarityScore (0 a 15): "Acolhimento e clareza sem jargão" (passed=true se >= 12 e comunicação cordial sem jargão interno).`;

    try {
      const response = await generateWithRetryAndFallback(ai, {
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              answeredScore: { type: Type.INTEGER, description: 'Pontuação de 0 a 35 para clareza e pertinência da resposta às dúvidas.' },
              answeredPassed: { type: Type.BOOLEAN },
              answeredDetail: { type: Type.STRING, description: 'Explicação curta e objetiva (1 frase) do porquê passou ou não.' },
              solvedScore: { type: Type.INTEGER, description: 'Pontuação de 0 a 30 para resolução efetiva do caso.' },
              solvedPassed: { type: Type.BOOLEAN },
              solvedDetail: { type: Type.STRING, description: 'Explicação curta (1 frase) se o caso foi solucionado ou ficou pendente.' },
              clarityScore: { type: Type.INTEGER, description: 'Pontuação de 0 a 15 para acolhimento e ausência de jargão interno.' },
              clarityPassed: { type: Type.BOOLEAN },
              clarityDetail: { type: Type.STRING, description: 'Explicação curta (1 frase) sobre tom e clareza.' },
              isEchoOrCopyDetected: { type: Type.BOOLEAN, description: 'True se a colaboradora apenas repetiu, copiou ou reformulou a pergunta do paciente ou não respondeu o assunto.' },
              feedback: { type: Type.STRING, description: 'Parecer curto objetivo com pontos fortes e o que ajustar.' },
            },
            required: [
              'answeredScore',
              'answeredPassed',
              'answeredDetail',
              'solvedScore',
              'solvedPassed',
              'solvedDetail',
              'clarityScore',
              'clarityPassed',
              'clarityDetail',
              'isEchoOrCopyDetected',
              'feedback',
            ],
          },
        },
      });
      const parsed = JSON.parse((response.text || '{}').trim()) as {
        answeredScore?: number;
        answeredPassed?: boolean;
        answeredDetail?: string;
        solvedScore?: number;
        solvedPassed?: boolean;
        solvedDetail?: string;
        clarityScore?: number;
        clarityPassed?: boolean;
        clarityDetail?: string;
        isEchoOrCopyDetected?: boolean;
        feedback?: string;
      };
      const isEcho = Boolean(parsed.isEchoOrCopyDetected);
      const answeredScore = isEcho
        ? Math.min(8, Math.max(0, Number(parsed.answeredScore ?? 5)))
        : Math.min(35, Math.max(0, Math.round(Number(parsed.answeredScore ?? 0))));
      const answeredPassed = !isEcho && Boolean(parsed.answeredPassed) && answeredScore >= 25;
      const solvedScore =
        isEcho || !answeredPassed
          ? Math.min(10, Math.max(0, Number(parsed.solvedScore ?? 8)))
          : Math.min(30, Math.max(0, Math.round(Number(parsed.solvedScore ?? 0))));
      const solvedPassed = answeredPassed && !isEcho && Boolean(parsed.solvedPassed) && solvedScore >= 22;
      const clarityScore = Math.min(15, Math.max(0, Math.round(Number(parsed.clarityScore ?? 10))));
      const clarityPassed = Boolean(parsed.clarityPassed) && clarityScore >= 12;

      res.json({
        answeredScore,
        answeredPassed,
        answeredDetail: String(parsed.answeredDetail || '').trim(),
        solvedScore,
        solvedPassed,
        solvedDetail: String(parsed.solvedDetail || '').trim(),
        clarityScore,
        clarityPassed,
        clarityDetail: String(parsed.clarityDetail || '').trim(),
        isEchoOrCopyDetected: isEcho,
        feedback: String(parsed.feedback || '').trim(),
      });
    } catch (err) {
      const parsed = extractApiError(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post('/api/ai/analyze-voice', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor para processar a amostra de voz.',
      });
      return;
    }

    const { audioBase64, mimeType, speakerName } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      speakerName?: string;
    };

    if (!audioBase64 || typeof audioBase64 !== 'string') {
      res.status(400).json({ error: 'Áudio da amostra não enviado.' });
      return;
    }

    const cleanMime =
      typeof mimeType === 'string' && mimeType.startsWith('audio/')
        ? mimeType.split(';')[0]
        : 'audio/webm';

    try {
      const response = await generateWithRetryAndFallback(
        ai,
        {
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: cleanMime,
                  data: audioBase64,
                },
              },
              {
                text: `Analise esta gravação de voz de ${speakerName || 'uma colaboradora'} em português do Brasil para configurar a narração da IA nos vídeos e treinamentos da ClickCannabis.
Extraia:
1) transcript: transcrição fiel do que foi falado.
2) timbre: descrição curta em português do timbre e qualidade vocal (ex: "Voz feminina clara, acolhedora e firme").
3) pace: ritmo predominante ("pausado", "moderado" ou "dinâmico").
4) matchedBaseVoice: escolha a voz base que mais se aproxima do registro vocal dentre exatamente: "Kore" (feminina clara/equilibrada), "Zephyr" (feminina suave/brilhante), "Puck" (ágil/expressiva), "Charon" (grave/serena), "Fenrir" (grave/firme).
5) ttsStylePrompt: instrução em inglês detalhada para direcionar síntese de fala (Voice Design) reproduzindo esse timbre, entonação, velocidade e naturalidade em português do Brasil.
6) summary: 1 frase curta em português resumindo o perfil vocal captado.`,
              },
            ],
          },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                transcript: { type: Type.STRING },
                timbre: { type: Type.STRING },
                pace: { type: Type.STRING },
                matchedBaseVoice: { type: Type.STRING },
                ttsStylePrompt: { type: Type.STRING },
                summary: { type: Type.STRING },
              },
              required: ['transcript', 'timbre', 'pace', 'matchedBaseVoice', 'ttsStylePrompt', 'summary'],
            },
          },
        },
        false
      );

      const parsed = JSON.parse((response.text || '{}').trim()) as {
        transcript?: string;
        timbre?: string;
        pace?: string;
        matchedBaseVoice?: string;
        ttsStylePrompt?: string;
        summary?: string;
      };

      const allowedVoices = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
      const matchedBaseVoice = allowedVoices.has(parsed.matchedBaseVoice || '')
        ? parsed.matchedBaseVoice!
        : 'Kore';

      res.json({
        transcript: parsed.transcript || '',
        timbre: parsed.timbre || 'Voz natural em português do Brasil',
        pace: parsed.pace || 'moderado',
        matchedBaseVoice,
        ttsStylePrompt:
          parsed.ttsStylePrompt ||
          'Natural, warm Brazilian Portuguese speaker with clear articulation and steady moderate pace',
        summary:
          parsed.summary || 'Perfil vocal processado pela IA para substituir a voz padrão.',
      });
    } catch (err) {
      const parsedErr = extractApiError(err);
      res.status(parsedErr.status).json({ error: parsedErr.message });
    }
  });

  app.post('/api/ai/tts', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada para narração neural.',
      });
      return;
    }

    const { text, voiceProfile } = req.body as {
      text?: string;
      voiceProfile?: {
        matchedBaseVoice?: string;
        ttsStylePrompt?: string;
      } | null;
    };
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 900) : '';
    if (!cleanText) {
      res.status(400).json({ error: 'Texto de narração vazio.' });
      return;
    }

    const allowedVoices = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
    const hasCustomProfile = Boolean(voiceProfile?.ttsStylePrompt);
    const chosenVoice =
      voiceProfile?.matchedBaseVoice && allowedVoices.has(voiceProfile.matchedBaseVoice)
        ? voiceProfile.matchedBaseVoice
        : 'Kore';
    const chosenStyle =
      voiceProfile?.ttsStylePrompt ||
      'Clear, warm, professional corporate trainer speaking Brazilian Portuguese';

    try {
      const response = await ai.models.generateContent({
        model: hasCustomProfile ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: chosenStyle,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: chosenVoice },
            },
          },
        },
      });

      const part = response.candidates?.[0]?.content?.parts?.[0];
      const audioBase64 = part?.inlineData?.data;
      if (!audioBase64) {
        res.status(502).json({ error: 'Não foi possível gerar o áudio da cena.' });
        return;
      }

      const rawMime = (part?.inlineData?.mimeType || 'audio/wav').toLowerCase();
      let finalBase64 = audioBase64;
      let finalMime = part?.inlineData?.mimeType || 'audio/wav';

      if (rawMime.includes('l16') || rawMime.includes('pcm')) {
        const rateMatch = rawMime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
        const pcmBuf = Buffer.from(audioBase64, 'base64');
        const wavHeader = Buffer.alloc(44);
        wavHeader.write('RIFF', 0);
        wavHeader.writeUInt32LE(36 + pcmBuf.length, 4);
        wavHeader.write('WAVE', 8);
        wavHeader.write('fmt ', 12);
        wavHeader.writeUInt32LE(16, 16); // PCM fmt chunk size
        wavHeader.writeUInt16LE(1, 20); // PCM format
        wavHeader.writeUInt16LE(1, 22); // Mono
        wavHeader.writeUInt32LE(sampleRate, 24);
        wavHeader.writeUInt32LE(sampleRate * 2, 28); // ByteRate
        wavHeader.writeUInt16LE(2, 32); // BlockAlign
        wavHeader.writeUInt16LE(16, 34); // BitsPerSample
        wavHeader.write('data', 36);
        wavHeader.writeUInt32LE(pcmBuf.length, 40);
        finalBase64 = Buffer.concat([wavHeader, pcmBuf]).toString('base64');
        finalMime = 'audio/wav';
      }

      res.json({
        audioBase64: finalBase64,
        mimeType: finalMime,
      });
    } catch (err) {
      const parsed = extractApiError(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Central de Treinamentos server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
