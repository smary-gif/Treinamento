export type AppView =
  | 'trainee'
  | 'reciclagem'
  | 'simulacao'
  | 'subsetores'
  | 'solicitacoes'
  | 'confirmacao'
  | 'consultas'
  | 'reagendar'
  | 'crm'
  | 'trilha'
  | 'treinamento'
  | 'apadrinhamento'
  | 'administracao';

export type AtendStatus =
  | 'Aberto Pelo Clico'
  | 'Indefinido'
  | 'Resolvido'
  | 'Aberto'
  | 'Fechado'
  | 'Aguardando'
  | 'Em Atendimento';

export type AtendTabKey = 'abertos' | 'aguardando' | 'finalizados';
export type CrmStatus = string;
export type SolStatus = 'pendente' | 'intervencao' | 'medico' | 'atraso' | 'concluido';
export type ConfirmPhase = 'agendado' | 'confirmacao' | 'pre' | 'acesso';

export interface GuideStep {
  titulo: string;
  quando: string;
  texto: string;
  detalhe: string;
}

export interface ShortcutItem {
  cmd: string;
  texto: string;
}

export interface RoteiroRule {
  id: string;
  setor: string;
  gatilho: string;
  resposta: string;
}

export interface SubsectorGuide {
  tour: string;
  nome: string;
  desc: string;
  passos: string;
}

export interface CareerLevel {
  nome: string;
  desc: string;
}

export interface LeadershipHierarchy {
  coordenadora: string;
  lideranca: string;
  liderancaTreinamento: string;
  treinadora?: string;
}

export interface PortalConfig {
  portalNome: string;
  portalSub: string;
  lideranca?: LeadershipHierarchy;
  madrinha: {
    nome: string;
    cargo: string;
    aviso: string;
  };
  promocao: string;
  filtroDepartamentos: string[];
  encaminharDepartamentos: string[];
  guia: GuideStep[];
  atalhos: ShortcutItem[];
  templates: {
    agendamento: string;
    lembrete7h: string;
    lembrete2h: string;
    acesso: string;
  };
  niveis: CareerLevel[];
  aprimorarPadrao: string[];
  subsetores: SubsectorGuide[];
  subsetoresVersion?: string;
  pacientesSimulados: number;
  treinoInicio: string;
  treinoOrdem: string[];
  removedCollaborators?: string[];
  roteiroCustom?: RoteiroRule[];
}

export interface ChatMessage {
  id: string;
  from: 'sys' | 'api' | 'op' | 'pac' | 'evt';
  text: string;
  label?: string;
  d?: string;
  t: string;
  ts?: number;
  seeded?: boolean;
  aiAnswered?: boolean;
  aiClosing?: boolean;
}

export interface InternalNote {
  id: string;
  tipo: string;
  text: string;
  audio?: string | null;
  t: string;
}

export interface PatientScenario {
  id?: string;
  tipo?: string;
  origem?: 'WhatsApp' | 'Reclame Aqui';
  nivel?: 'Trainee' | 'Avançado (Reciclagem)';
  critico?: boolean;
  desc: string;
  first?: string;
  replies?: string[];
  entrega?: boolean;
  silent?: number;
  crm?: CrmStatus;
}

export interface ConsultationHistoryItem {
  num: string;
  data: string;
  tipo: string;
  medico: string;
  obs: string;
}

export interface DeliveryHistoryItem {
  pedido: string;
  data: string;
  itens: string;
  status: string;
}

export interface SolAttachment {
  kind: 'Receita' | 'Documento';
  nome: string;
  kb: number;
}

export interface SolicitationRecord {
  tipo: string;
  medico: string;
  st: SolStatus;
  urg: boolean;
  receita: string;
  obs: string;
  anexos: SolAttachment[];
  h: string[];
}

export interface PatientCase {
  id: string;
  key: string;
  dept: string;
  k: number;
  first: string;
  nome: string;
  proc: string;
  tel: string;
  medico: string;
  link: string;
  email: string;
  hora: string;
  data: string;
  tipo: string;
  origem?: 'WhatsApp' | 'Reclame Aqui';
  nivel?: 'Trainee' | 'Avançado (Reciclagem)';
  critico?: boolean;
  isMed?: boolean;
  status: string;
  manualScheduled?: boolean;
  paymentStatus?: 'Gratuita' | 'Paga';
  pipeline?: string;
  crm: CrmStatus | null;
  atend: AtendStatus;
  fase: ConfirmPhase;
  ev: number;
  sc: PatientScenario;
  msgs: ChatMessage[];
  notas: InternalNote[];
  opCount: number;
  typing: boolean;
  unread: boolean;
  hist: {
    consultas: ConsultationHistoryItem[];
    entregas: DeliveryHistoryItem[];
  };
  medMsgs: string[];
  sol?: SolicitationRecord;
  scriptIdx?: Record<string, number>;
  updatedAt?: number;
}

export interface ConsultationRow {
  id: string;
  pid: string | null;
  nome: string;
  proc: string;
  medico: string;
  dateKey: string;
  dataBr: string;
  hora: string;
  tipo: string;
  status: string;
  anamnese: boolean;
}

export type TraineeStageKey = 'd1' | 'd2' | 'd3' | 'final';

export interface TraineeQuestionRaw {
  q: string;
  o: string[];
  c: number | number[];
  w: string;
}

export interface TraineeQuestionShuffled {
  q: string;
  o: string[];
  c: number[];
  m: boolean;
  w: string;
}

export interface TraineePracticeTask {
  id: string;
  text: string;
  deptKey?: string;
  hint: string;
}

export interface TraineeDayDef {
  k: 'd1' | 'd2' | 'd3';
  nivel: 'Básico' | 'Intermediário' | 'Avançado';
  titulo: string;
  meta: string;
  subs: Array<[string, string[]]>;
  prat: TraineePracticeTask[];
  pool: TraineeQuestionRaw[];
}

export interface TraineeProgressStore {
  prac: Record<string, boolean>;
  best: Partial<Record<TraineeStageKey, number>>;
  tries: Partial<Record<TraineeStageKey, number>>;
  date: Partial<Record<TraineeStageKey, string>>;
  simSignals: Record<string, boolean>;
  aiCasesEvaluated?: number;
  aiCasesApproved?: number;
  simResetAt?: number;
}

export interface TraineeSummary {
  currentStageLabel: string;
  completedStages: number;
  totalStages: number;
  practicesDone: number;
  totalPractices: number;
  trilhaPct: number;
  aiCasesApproved: number;
}

export interface TrilhaStage {
  id: string;
  t: string;
  d: string;
  items: Array<[string, string, string]>;
  quiz: Array<[string, string[], number]>;
}

export interface TeamMember {
  apelido: string;
  nome: string;
  email: string;
  subsetor: string;
}

export interface CronoSubProgress {
  teoria?: boolean;
  tData?: string;
  pratica?: boolean;
  pData?: string;
  nivel?: string;
  obs?: string;
}

export interface CronoRecord {
  nome: string;
  subs: Record<string, CronoSubProgress>;
  obsGeral?: string;
  statusManual?: string;
  at?: number;
  por?: string;
}

export interface MentorshipComment {
  id: string;
  tipo: 'Comentário' | 'Ponto de melhoria' | 'Elogio' | 'Sugestão';
  texto: string;
  autor: string;
  ts: number;
}

export interface MentorshipChatMsg {
  id: string;
  de: 'trainee' | 'madrinha';
  texto: string;
  ts: number;
}

export interface CoachStep {
  sel: string;
  text: string;
  sig?: string;
  check?: (value: string) => boolean;
  view?: AppView;
}

export type TenureBracket =
  | 'veterana_1a'
  | 'plena_6m'
  | 'intermediaria_3m'
  | 'recente';

export type ReciclagemStatus = 'Pendente' | 'Em reciclagem' | 'Aprovada' | 'Vencida';

export interface ReciclagemModuleDef {
  id: string;
  ordem: string;
  titulo: string;
  foco: string;
  deptKey: string;
  atualizacoes: string[];
  checklist: Array<{ id: string; text: string; hint: string }>;
}

export interface ReciclagemCalibrationPoint {
  id: string;
  tema: string;
  observacao: string;
  autor: string;
  data: string;
  resolvido: boolean;
}

export interface ReciclagemPersonProgress {
  tenure: TenureBracket;
  subsetorPrincipal: string;
  ciclo: string;
  checklist: Record<string, boolean>;
  examBest?: number;
  examTries: number;
  examDate?: string;
  calibracoes: ReciclagemCalibrationPoint[];
  obsLideranca?: string;
}

export interface AiVoiceProfile {
  enabled: boolean;
  speakerName: string;
  transcript: string;
  timbre: string;
  pace: string;
  matchedBaseVoice: string;
  ttsStylePrompt: string;
  summary: string;
  updatedAt: number;
}

export interface EditableVideoScene {
  id: string;
  title: string;
  screenLabel: string;
  narration: string;
  visualType:
    | 'chat'
    | 'agendamento'
    | 'reagendamento'
    | 'confirmacao'
    | 'crm'
    | 'medicos'
    | 'kanban';
  highlights: string[];
  topics?: { title: string; detail: string }[];
  callout: string;
  durationSec: number;
  audioUrl?: string;
}

export interface EditableVideoScript {
  key: string;
  version?: string;
  title: string;
  subtitle: string;
  totalLabel: string;
  externalVideoUrl?: string;
  scenes: EditableVideoScene[];
}

export interface TrilhaStore {
  items: Record<string, boolean>;
  quiz: Record<string, number>;
  valid: Record<string, { by: string; at: number }>;
  updatedAt?: number;
  itemsUpdatedAt?: number;
  validUpdatedAt?: number;
  completedAt?: number;
  completedBy?: string;
  lastQuizAnswers?: Record<string, Record<number, number>>;
}

export interface SimulationCriterionResult {
  key: string;
  label: string;
  earned: number;
  max: number;
  passed: boolean;
  detail: string;
}

export interface SimulationCaseEval {
  id: string;
  caseId: string;
  patientName: string;
  dept: string;
  deptKey: string;
  testerName: string;
  evaluatedBy: string;
  evaluatedAt: number;
  score: number;
  approved: boolean;
  avgResponseSec: number | null;
  resolutionTimeSec?: number | null;
  responseTimesSec: number[];
  turnsCount: number;
  notesCount: number;
  atendStatus: AtendStatus;
  criteria: SimulationCriterionResult[];
  strengths: string[];
  improvements: string[];
}

export interface SimulationPerformanceStats {
  totalEvaluated: number;
  approvedCount: number;
  avgScoreAll: number | null;
  avgScoreLast5: number | null;
  avgResponseSecAll: number | null;
  avgResponseSecLast5: number | null;
  avgResolutionSecAll?: number | null;
  avgResolutionSecLast5?: number | null;
  last5: SimulationCaseEval[];
  all: SimulationCaseEval[];
}

export interface SharedPortalContent {
  cfg?: PortalConfig;
  videoOverrides?: Record<string, EditableVideoScript>;
  sceneAudioUrls?: Record<string, string>;
  sharedVoiceProfile?: AiVoiceProfile | null;
  teamSubsectors?: Record<string, string>;
  opsAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  reciclagemAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  recSimAccessOverrides?: Record<string, 'unlocked' | 'locked'>;
  traineeByPerson?: Record<string, TraineeProgressStore>;
  reciclagemByPerson?: Record<string, ReciclagemPersonProgress>;
  trilhaData?: Record<string, TrilhaStore>;
  cronoRecords?: Record<string, CronoRecord>;
  mentorsByPerson?: Record<string, string>;
  mentorshipComments?: Record<string, MentorshipComment[]>;
  mentorshipChats?: Record<string, MentorshipChatMsg[]>;
  customCollaborators?: string[];
  simEvaluationsByPerson?: Record<string, SimulationCaseEval[]>;
  simRespondedCasesByPerson?: Record<string, PatientCase[]>;
  simResetAtByPerson?: Record<string, number>;
  updatedAt?: number;
}
