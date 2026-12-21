/**
 * Host half of the dsh-notify-user bundle.
 *
 * Everything here is registered on the plugin's own context, so unloading the row removes it:
 * the notify_user tool with the usage guidance attached to its declaration, a reminder for a
 * model that has gone a long run of tool calls without posting, and the scoped deny that keeps
 * the tool out of delegated agents. A delegated subagent receives none of them: the person
 * follows the lead conversation, so an update from a child is noise that costs it a call
 * and a turn.
 */
import { randomUUID } from 'node:crypto';

export const name = 'dsh-notify-user';
export const inject = ['tools', 'agents'];

const TOOL_NAME = 'notify_user';
const DELIVERED = 'Update shown to the user.';
/** PTC's program entry: the wrapper call is not an independent tool call for reminder purposes. */
const PROGRAM_ENTRY = 'run_code';
const NUDGE_SOURCE = 'notify-user-nudge';
/** Projection key carrying each Session's latest update to the browser Session panel. */
const PROJECTION_KEY = 'notifyUserLatest';

/**
 * Whether the agent runs a delegated session, read from the same session-header marker the
 * client half badges a historical subagent card with. Absent data reads as top-level, so a
 * live lead agent never loses the tool to a shape change.
 * @param {object | undefined} agent
 * @returns whether the session is delegated work
 */
const isSubagent = (agent) => agent?.session?.header?.origin === 'subagent';

const DEFAULT_NUDGE_AFTER = 8;
const DEFAULT_NUDGE_REPEAT = 8;

const DESCRIPTION = [
  'Post a progress update to the user in the conversation without ending your turn. The update stays in the conversation, so the user can read it again later.',
  '',
  '**When to use:**',
  '1. Early in a multi-step task, describe your approach so the user can follow your work.',
  '2. Report meaningful findings and phase conclusions, separating confirmed results from hypotheses.',
  '3. Before a long-running step, say what you are waiting for and why.',
  '4. When blocked, explain the blocker and your next step.',
  '5. Every update must have a title that names the actual finding, task, or phase; generic labels such as 进度更新 or Progress update are not titles.',
  '',
  '**How to use:**',
  '- Keep the title to one line of plain text, without Markdown or a trailing period: state a specific finding, task, or current phase in a few words. Never use category labels such as 进度更新, 状态更新, Progress update, or Status update.',
  '- Write the message as you would update a colleague in chat: open with two to four sentences giving the evidence and reasoning behind the title, then put the details in a few bullet points, short paragraphs, or key-value lines with file paths and error excerpts. Avoid tables and wide code blocks: the update can be shown in a narrow column. Do not repeat the title.',
  '- Batch the update with your next tool calls.',
  '- Keep every finding the user needs in your final reply: an update is a progress note, not the answer.',
  '- Do not use an update to ask a question, request a decision, or deliver the final answer.',
].join('\n');

const GUIDANCE =
  'When notify_user is available, use it proactively to keep the end user informed while you work: ' +
  'for a multi-step task, post an early update describing your approach, then report meaningful findings, ' +
  'phase conclusions, long waits, and blockers. Every update needs a specific title naming its finding, task, or phase; ' +
  'do not use generic labels such as 进度更新 or Progress update.';

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'message'],
  properties: {
    title: {
      type: 'string',
      description:
        'Required: a one-line, specific headline naming the actual finding, task, or current phase, under roughly 60 characters. Do not use generic labels such as 进度更新 or Progress update.',
    },
    message: {
      type: 'string',
      description:
        'The details behind the title, without repeating it: a short paragraph followed by a few bullet points, under roughly 1000 characters.',
    },
  },
};

/**
 * Check the arguments the model sent. The Host forwards bare tool parameters without validating
 * them, so a malformed argument has to come back as a tool result instead of an exception.
 * @param {unknown} args
 * @returns {string | undefined} the model-facing rejection, or undefined when the arguments are usable
 */
function argumentError(args) {
  const input = typeof args === 'object' && args !== null ? args : {};
  const title = input.title;
  if (typeof title !== 'string') return 'title is required and must be a string.';
  if (title.trim().length === 0) return 'title must not be empty.';
  if (/[\r\n]/u.test(title)) return 'title must be a single line.';
  const titleKey = title.toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, '');
  const genericTitles = new Set([
    '进度', '进度更新', '进度汇报', '进度报告', '状态', '状态更新', '状态汇报', '状态报告',
    '工作进度', '工作进展', '工作状态', '任务进度', '任务进展', '任务状态', '更新',
    '进行中', '处理中', '正在处理', '调查中', '仍在处理中',
    'progress', 'progressupdate', 'progressupdates', 'progressreport', 'status', 'statusupdate',
    'statusupdates', 'statusreport', 'update', 'updates', 'working', 'workingonit', 'stillworking', 'inprogress',
  ]);
  if (genericTitles.has(titleKey)) {
    return 'title must state a specific finding, task, or phase; generic progress labels are not allowed.';
  }
  const message = input.message;
  if (typeof message !== 'string' || message.trim().length === 0) return 'message must not be empty.';
  return undefined;
}

/**
 * The latest update one Session published: the argument values the tool accepted, the
 * appending event's time, and the call id the browser keys one manual expansion choice by.
 * @typedef {{ title: string, message: string, time: number, callId: string }} LatestUpdate
 */

/**
 * Validate a persisted or wire value of the projection. The registry hands persisted state and
 * published views back only when this accepts them, so a rejected value folds from `init`.
 * @param {unknown} value
 * @returns {LatestUpdate | null}
 */
function parseLatest(value) {
  if (value === null) return null;
  const record = typeof value === 'object' && value !== null ? /** @type {Record<string, unknown>} */ (value) : {};
  const { title, message, time, callId } = record;
  if (typeof title !== 'string' || title.length === 0) throw new Error('latest update: title must be a non-empty string');
  if (typeof message !== 'string' || message.trim().length === 0) throw new Error('latest update: message must be a non-empty string');
  if (typeof time !== 'number' || !Number.isFinite(time)) throw new Error('latest update: time must be a finite number');
  if (typeof callId !== 'string' || callId.length === 0) throw new Error('latest update: callId must be a non-empty string');
  return { title, message, time, callId };
}

/**
 * One native `tool/call` or PTC `tool/ptc-dispatch-start` as a published update, or null when that
 * call posted nothing. The tool rejects an unusable argument set with a tool result, so the same
 * check here keeps rejected calls out of the panel while leaving them in the conversation as the
 * model saw them.
 * @param {{ arguments?: unknown, callId?: unknown, subCallId?: unknown }} data the logged call
 * @param {number} time the appending event's timestamp
 * @returns {LatestUpdate | null}
 */
function latestOfCall(data, time) {
  let args;
  if (typeof data.arguments === 'string') {
    try {
      args = JSON.parse(data.arguments);
    } catch {
      return null;
    }
  } else if (typeof data.arguments === 'object' && data.arguments !== null) {
    args = data.arguments;
  } else {
    return null;
  }
  if (argumentError(args) !== undefined) return null;
  const input = /** @type {{ title: string, message: string }} */ (args);
  // The panel keys one expansion choice by this id, so a call without one is not showable.
  const callId = typeof data.callId === 'string'
    ? data.callId
    : typeof data.subCallId === 'string' ? data.subCallId : '';
  if (callId === '') return null;
  return {
    title: input.title,
    message: input.message,
    time,
    callId,
  };
}

/**
 * The Host's read model of a Session's latest update. It folds the durable log, so the browser
 * rebuilds the panel entry after a reload, and an older Session shows the update it published last.
 * Every other event returns the same state reference, which suppresses downstream work.
 */
const progressProjection = {
  key: PROJECTION_KEY,
  // Version 2 folds PTC sub-call starts into the same latest-update state; older
  // checkpoints replay from the log instead of keeping a state that missed them.
  stateVersion: 2,
  stateSchema: {
    parse: (value) => {
      const record = typeof value === 'object' && value !== null ? /** @type {Record<string, unknown>} */ (value) : {};
      return { latest: parseLatest(record.latest ?? null) };
    },
  },
  init: () => ({ latest: null }),
  apply: (state, event) => {
    if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start') return state;
    if (event.data?.name !== TOOL_NAME) return state;
    const latest = latestOfCall(event.data, event.time);
    return latest === null ? state : { latest };
  },
  wire: {
    viewSchema: { parse: parseLatest },
    // The state reference changes only when an update lands, so an equal identity repaints nothing.
    view: (state) => state.latest,
  },
};

/**
 * The reminder text. This plugin counts individual tool calls in tools/post-execute rather than
 * the model's rounds, so the sentence has to say tool calls.
 * @param {number} calls
 */
const nudgeText = (calls) =>
  '<system-reminder>\nYou have made ' + calls + ' tool calls without a notify_user update \u2014 the user has seen no progress from you since. ' +
  'Post one now: a specific one-line title stating your finding, current task, or phase, and a message under roughly 1000 characters ' +
  'with the details and what you will do next. Batch it with your next tool calls.\n</system-reminder>';

/**
 * The reminder as a user-role notice. The source kind is load-bearing: without a kind of its own
 * the reminder would render as a message the person wrote.
 * @param {number} calls
 */
function nudgeMessage(calls) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: nudgeText(calls) }],
    source: { kind: NUDGE_SOURCE, form: 'notice', summary: 'notify_user \u00d7 ' + calls },
  };
}

/**
 * Register the Host half.
 * @param {object} ctx Cordis context
 * @param {object} [config] Loader row config
 */
export function apply(ctx, config = {}) {
  /** The Host logger is optional: without it an unusable setting is dropped silently. */
  let logger;
  try {
    logger = ctx.get?.('logger');
  } catch {
    logger = undefined;
  }
  const warn = (message) => logger?.warn?.(message);

  /** A positive integer setting, keeping the fallback when the row's value is unusable. */
  const setting = (raw, fallback, field) => {
    if (raw === undefined) return fallback;
    if (Number.isInteger(raw) && raw > 0) return raw;
    warn('dsh-notify-user: ' + field + ' must be a positive integer; using ' + fallback + '.');
    return fallback;
  };

  const enabled = config.enabled !== false;
  const nudgeAfter = setting(config.nudgeAfterRounds, DEFAULT_NUDGE_AFTER, 'nudgeAfterRounds');
  const nudgeRepeat = setting(config.nudgeRepeatRounds, DEFAULT_NUDGE_REPEAT, 'nudgeRepeatRounds');

  /**
   * Per-agent run of tool calls, released with the agent. remindedAt is the run length at the last
   * reminder, which also throttles the next one.
   * @type {WeakMap<object, { calls: number, remindedAt: number }>}
   */
  const runs = new WeakMap();

  /**
   * The deny layer this plugin installed for each delegated agent. The layer lives on the
   * agent's scoped context, so it is released on agent disposal and when the plugin unloads.
   * @type {Map<object, () => void>}
   */
  const subagentRestrictions = new Map();

  /** Install one deny layer for a delegated agent, at most once. */
  const restrictSubagent = (agent) => {
    if (!enabled || !isSubagent(agent) || subagentRestrictions.has(agent)) return;
    subagentRestrictions.set(agent, agent.ctx.tools.restrict({ deny: [TOOL_NAME] }));
  };

  /** Lift one delegated agent's deny layer, if this plugin installed it. */
  const releaseSubagent = (agent) => {
    const release = subagentRestrictions.get(agent);
    if (release === undefined) return;
    subagentRestrictions.delete(agent);
    release();
  };

  /**
   * Register the read model inside its own injection, so a Host without the projection registry
   * keeps the tool and the conversation card and only loses the Session panel entry.
   */
  ctx.inject(['sessionProjections'], (projectionCtx) => {
    projectionCtx.effect(() => {
      let handle;
      let released = false;
      Promise.resolve(projectionCtx.sessionProjections.register(progressProjection)).then(
        (registered) => {
          if (released) void registered.dispose();
          else handle = registered;
        },
        (error) => {
          warn('dsh-notify-user: the latest-progress projection did not register; the Session panel shows no progress: ' + String(error?.message ?? error));
        },
      );
      return () => {
        released = true;
        if (handle !== undefined) void handle.dispose();
      };
    }, 'dsh-notify-user: latest progress projection');
  });

  if (enabled) {
    ctx.tools.register({
      name: TOOL_NAME,
      description: DESCRIPTION,
      parameters: PARAMETERS,
      // The registry renders this guidance with the declaration, including the PTC program
      // binding; a scoped deny removes both.
      guidance: { order: 'TOOL_REPORT', text: GUIDANCE },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      // Posting an update touches nothing shared, so its siblings need not wait for it.
      isConcurrencySafe: () => true,
      execute(args, exec) {
        // The call is the reset. A nested program call also reaches the post-execute
        // listener; resetting here clears the run before the tool result is posted.
        if (exec?.agent !== undefined) runs.delete(exec.agent);
        const failure = argumentError(args);
        if (failure !== undefined) return failure;
        return DELIVERED;
      },
    });
  }

  // A delegated subagent must not receive the tool: its cards land in a session the person
  // is not following. The scoped deny hides the declaration and its guidance on the next request.
  ctx.effect(() => () => {
    for (const release of subagentRestrictions.values()) release();
    subagentRestrictions.clear();
  }, 'dsh-notify-user: subagent tool restrictions');
  ctx.on('agent/created', ({ agent }) => {
    restrictSubagent(agent);
  });
  ctx.on('agent/disposed', ({ agent }) => {
    releaseSubagent(agent);
  });
  for (const agent of ctx.agents.list()) restrictSubagent(agent);

  /**
   * Advance the calling agent's run and build the reminder when one is due.
   * @param {{ agent?: object, name: string }} exec tool run context
   */
  const observe = (exec) => {
    const agent = exec.agent;
    if (agent === undefined) return undefined;
    if (exec.name === TOOL_NAME) {
      runs.delete(agent);
      return undefined;
    }
    // The PTC program entry wraps its nested calls; counting it would count the same work
    // twice. The nested calls reach this listener individually.
    if (exec.name === PROGRAM_ENTRY) return undefined;
    // A disabled deployment and a delegated agent are the plugin's own visibility conditions.
    // A user-imposed restriction can still hide the tool; a reminder is harmless there.
    if (!enabled || isSubagent(agent)) return undefined;
    const run = runs.get(agent) ?? { calls: 0, remindedAt: 0 };
    run.calls += 1;
    runs.set(agent, run);
    if (run.calls < nudgeAfter) return undefined;
    if (run.calls - run.remindedAt < nudgeRepeat) return undefined;
    run.remindedAt = run.calls;
    return nudgeMessage(run.calls);
  };

  // The reminder rides on the tool result: unlike an inbox injection it is guaranteed to reach
  // the next request even when that request has already claimed its messages.
  ctx.on('tools/post-execute', async (exec, _result, next) => {
    const reminder = observe(exec);
    const decision = await next();
    if (reminder === undefined || typeof decision !== 'object' || decision === null) return decision;
    return { ...decision, additionalContexts: [reminder, ...(decision.additionalContexts ?? [])] };
  });

  // A message from the person restarts the run: the model is answering them now.
  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    if (messages.some((message) => message.source?.kind === 'user')) runs.delete(agent);
    return next();
  });
}
