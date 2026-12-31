import { z } from 'zod';
import { botPermissionsSchema } from './botPermissions.js';
import { screenCodecSchema } from './screenSharing.js';

export const DEVELOPMENT_QA_SCENARIOS = ['connected', 'empty-forum', 'server-settings', 'voice', 'voice-receive', 'music', 'home', 'login', 'bot-install', 'tool-consent', 'updates'] as const;
export type DevelopmentQaScenario = typeof DEVELOPMENT_QA_SCENARIOS[number];

const loopbackManifest = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && !!url.port &&
      url.pathname === '/manifest' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}, 'QA bot manifests must belong to a loopback service owned by the launcher.');

export const developmentQaConfigSchema = z.object({
  runId: z.string().uuid(),
  scenario: z.enum(DEVELOPMENT_QA_SCENARIOS),
  role: z.enum(['owner', 'member']).optional(),
  smoke: z.boolean(),
  realMedia: z.boolean().optional(),
  /** Joins the first voice channel, microphone muted, before reporting ready. */
  joinVoice: z.boolean().optional(),
  /** The two people become friends: the member asks and the owner accepts, through the real requests. */
  befriend: z.enum(['ask', 'accept']).optional(),
  /** In the prepared call, the owner shares two screens and the member watches them. */
  screens: z.enum(['share', 'watch']).optional(),
  /** Opts the owner's prepared monitor into sharing computer audio. */
  screenAudio: z.boolean().optional(),
  /** The codec the owner's prepared screens go out in, chosen in its settings as a person would; absent keeps the automatic choice. */
  screenCodec: screenCodecSchema.optional(),
  /** The owner's synthetic camera is on next to its screens, and the member focuses the first screen and the camera. */
  camera: z.boolean().optional(),
  nickname: z.string().min(2).max(32),
  server: z.object({
    host: z.literal('127.0.0.1'),
    port: z.number().int().min(1024).max(65535),
    name: z.string().min(1).max(50),
    password: z.string().min(16).max(128),
  }).strict(),
  bot: z.object({
    kind: z.enum(['sdk-fixture', 'production']),
    manifestUrl: loopbackManifest,
  }).strict().optional(),
  /** Port of the server the app itself hosts in the updates scenario, free when the launcher chose it. */
  hostedPort: z.number().int().min(1024).max(65535).optional(),
}).strict().superRefine((value, context) => {
  if (value.role === 'member' && value.scenario !== 'connected') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A QA member may only join the prepared connected scenario.' });
  }
  if (value.joinVoice && value.scenario !== 'connected') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Joining voice is prepared only in the connected scenario; voice scenarios already join.' });
  }
  if (value.befriend && (value.scenario !== 'connected' || (value.befriend === 'ask') !== (value.role === 'member'))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'The prepared friendship is asked by the member and accepted by the owner, in the connected scenario.' });
  }
  if (value.screens && (!value.joinVoice || (value.screens === 'watch') !== (value.role === 'member'))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Prepared screens are shared by the owner and watched by the member, both in the prepared call.' });
  }
  if (value.screenAudio && value.screens !== 'share') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Prepared computer audio requires the owner sharing screens.' });
  }
  if (value.screenCodec && value.screens !== 'share') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A prepared screen codec requires the owner sharing screens.' });
  }
  if (value.camera && (!value.screens || value.realMedia)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'The prepared camera is synthetic and goes with the prepared screens.' });
  }
  if (value.smoke && value.realMedia) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Real capture devices require interactive QA; smoke must remain synthetic.' });
  }
  if (['voice', 'voice-receive', 'music', 'bot-install', 'tool-consent'].includes(value.scenario) && !value.bot) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'This QA scenario requires a bot.' });
  }
  if (value.scenario === 'music' && value.bot?.kind !== 'production') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Music QA requires the explicit production MonkyBot checkout, never an SDK fixture.' });
  }
  if (value.scenario === 'voice-receive' && value.bot?.kind !== 'sdk-fixture') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Voice reception QA requires the explicit listening SDK fixture.' });
  }
  if (['home', 'login', 'updates'].includes(value.scenario) && value.bot) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Home, login and updates QA must not install a bot.' });
  }
  if ((value.scenario === 'updates') !== (value.hostedPort !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Only the updates scenario hosts a server inside the app, on the port the launcher chose.' });
  }
});
export type DevelopmentQaConfig = z.infer<typeof developmentQaConfigSchema>;

/**
 * Name of a run's directory under `.qa/runs`. Kept short because the client
 * profile lives inside it, and the native screen capture refuses paths over
 * 240 characters: in a checkout with a long path, `<scenario>-<uuid>` already
 * pushed the capture cache past it. The full id still identifies the run in
 * `launch.json` and over IPC.
 */
export function developmentQaRunName(runId: string): string {
  return runId.slice(0, 8);
}

export const developmentQaReportSchema = z.object({
  runId: z.string().uuid(),
  scenario: z.enum(DEVELOPMENT_QA_SCENARIOS),
  phase: z.enum(['connected', 'voice-joined', 'waiting-consent', 'ready', 'failed']),
  connected: z.boolean(),
  serverId: z.string().max(256).optional(),
  userId: z.string().max(256).optional(),
  textChannelId: z.string().max(256).optional(),
  voiceChannelId: z.string().max(256).optional(),
  botId: z.string().max(256).optional(),
  botPermissions: botPermissionsSchema.optional(),
  commandCount: z.number().int().nonnegative().optional(),
  peers: z.number().int().nonnegative().optional(),
  muted: z.boolean().optional(),
  /** Screens the client shares or watches in the prepared call. */
  screens: z.number().int().nonnegative().max(8).optional(),
  screenAudio: z.boolean().optional(),
  /** The owner's prepared camera is on air, or the member has it in focus with a screen. */
  camera: z.boolean().optional(),
  localConsentCount: z.number().int().nonnegative().optional(),
  localToolStatus: z.enum(['absent', 'installing', 'ready', 'invalid', 'removing', 'failed']).optional(),
  error: z.string().max(2000).optional(),
}).strict();
export type DevelopmentQaReport = z.infer<typeof developmentQaReportSchema>;
