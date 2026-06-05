import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import type { RunProcessResult } from "@paperclipai/adapter-utils/server-utils";
import {
  runChildProcess,
  asString,
  asNumber,
  asBoolean,
  asStringArray,
  parseObject,
  parseJson,
  buildPaperclipEnv,
  ensureAbsoluteDirectory,
  ensurePathInEnv,
  joinPromptSections,
  buildInvocationEnvForLogs,
  readPaperclipIssueWorkModeFromContext,
  readPaperclipRuntimeSkillEntries,
  resolvePaperclipDesiredSkillNames,
  renderTemplate,
  renderPaperclipWakePrompt,
  stringifyPaperclipWakePayload,
  DEFAULT_PAPERCLIP_AGENT_PROMPT_TEMPLATE,
} from "@paperclipai/adapter-utils/server-utils";
import { isKiroUnknownSessionError, KIRO_AUTH_REQUIRED_RE } from "./parse.js";
import { DEFAULT_KIRO_MODEL } from "../index.js";

function stripAnsi(text: string): string {
  return text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\u0007/g, "")
    .replace(/\u001b\][^\u001b]*\u001b\\/g, "")
    .replace(/\u001b\(B/g, "")
    .trim();
}

function extractCreditsFromKiroOutput(stdout: string, stderr: string): number | null {
  const strippedStdout = stripAnsi(stdout);
  const strippedStderr = stripAnsi(stderr);
  const combined = [strippedStdout, strippedStderr].join("\n");
  const match = combined.match(/Credits:\s*([\d.]+)/i);
  if (!match) return null;
  const value = parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
}

function extractKiroPlainTextOutput(stdout: string, stderr: string): string {
  const combined = [stdout, stderr].join("\n");
  const lines = combined.split(/\r?\n/).map((line) => stripAnsi(line)).filter(Boolean);
  const textLines: string[] = [];
  let inResponse = false;
  for (const line of lines) {
    if (!inResponse && /^>\s/i.test(line)) {
      inResponse = true;
      const cleaned = line.replace(/^>\s*/, "").trim();
      if (cleaned) textLines.push(cleaned);
      continue;
    }
    if (!inResponse && /^(?:Hello|Hi|Sure|Here|I can|Let me|The |This |Based|To |I'll|I will|Here's|Let's|Now |First|Let me |I'm |I am |We |Our )/i.test(line)) {
      inResponse = true;
      textLines.push(line.trim());
      continue;
    }
    if (inResponse) {
      if (/^(?:Credits:|Time:)/i.test(line)) {
        inResponse = false;
        continue;
      }
      textLines.push(line.trim());
    } else if (/^(?:error|Error|ERR|FAIL|fail|not found|unauthorized|login required|Monthly request limit|limits reset)/i.test(line)) {
      textLines.push(line.trim());
    }
  }
  return textLines.join("\n\n").trim() || stripAnsi(combined).trim();
}

const __moduleDir = path.dirname(fileURLToPath(import.meta.url));

function firstNonEmptyLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function hasNonEmptyEnvValue(env: Record<string, string>, key: string): boolean {
  const raw = env[key];
  return typeof raw === "string" && raw.trim().length > 0;
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const { runId, agent, runtime, config, context, onLog, onMeta, authToken } = ctx;

  const promptTemplate = asString(
    config.promptTemplate,
    DEFAULT_PAPERCLIP_AGENT_PROMPT_TEMPLATE,
  );
  const command = asString(config.command, "kiro-cli");
  const model = asString(config.model, DEFAULT_KIRO_MODEL).trim();
  const maxTurns = asNumber(config.maxTurnsPerRun, 0);
  const dangerouslySkipPermissions = asBoolean(config.dangerouslySkipPermissions, true);

  const workspaceContext = parseObject(context.paperclipWorkspace);
  const workspaceCwd = asString(workspaceContext.cwd, "");
  const workspaceSource = asString(workspaceContext.source, "");
  const workspaceId = asString(workspaceContext.workspaceId, "") || null;
  const workspaceRepoUrl = asString(workspaceContext.repoUrl, "") || null;
  const workspaceRepoRef = asString(workspaceContext.repoRef, "") || null;
  const agentHome = asString(workspaceContext.agentHome, "") || null;
  const configuredCwd = asString(config.cwd, "");
  const useConfiguredInsteadOfAgentHome = workspaceSource === "agent_home" && configuredCwd.length > 0;
  const effectiveWorkspaceCwd = useConfiguredInsteadOfAgentHome ? "" : workspaceCwd;
  const cwd = effectiveWorkspaceCwd || configuredCwd || process.cwd();
  await ensureAbsoluteDirectory(cwd, { createIfMissing: true });

  const envConfig = parseObject(config.env);
  const hasExplicitApiKey =
    typeof envConfig.PAPERCLIP_API_KEY === "string" && envConfig.PAPERCLIP_API_KEY.trim().length > 0;
  const env: Record<string, string> = { ...buildPaperclipEnv(agent) };
  env.PAPERCLIP_RUN_ID = runId;

  const wakeTaskId =
    (typeof context.taskId === "string" && context.taskId.trim().length > 0 && context.taskId.trim()) ||
    (typeof context.issueId === "string" && context.issueId.trim().length > 0 && context.issueId.trim()) ||
    null;
  const wakeReason =
    typeof context.wakeReason === "string" && context.wakeReason.trim().length > 0
      ? context.wakeReason.trim()
      : null;
  const wakeCommentId =
    (typeof context.wakeCommentId === "string" && context.wakeCommentId.trim().length > 0 && context.wakeCommentId.trim()) ||
    (typeof context.commentId === "string" && context.commentId.trim().length > 0 && context.commentId.trim()) ||
    null;
  const approvalId =
    typeof context.approvalId === "string" && context.approvalId.trim().length > 0
      ? context.approvalId.trim()
      : null;
  const approvalStatus =
    typeof context.approvalStatus === "string" && context.approvalStatus.trim().length > 0
      ? context.approvalStatus.trim()
      : null;
  const linkedIssueIds = Array.isArray(context.issueIds)
    ? context.issueIds.filter((value: unknown): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  const wakePayloadJson = stringifyPaperclipWakePayload(context.paperclipWake);
  const issueWorkMode = readPaperclipIssueWorkModeFromContext(context);

  if (wakeTaskId) env.PAPERCLIP_TASK_ID = wakeTaskId;
  if (issueWorkMode) env.PAPERCLIP_ISSUE_WORK_MODE = issueWorkMode;
  if (wakeReason) env.PAPERCLIP_WAKE_REASON = wakeReason;
  if (wakeCommentId) env.PAPERCLIP_WAKE_COMMENT_ID = wakeCommentId;
  if (approvalId) env.PAPERCLIP_APPROVAL_ID = approvalId;
  if (approvalStatus) env.PAPERCLIP_APPROVAL_STATUS = approvalStatus;
  if (linkedIssueIds.length > 0) env.PAPERCLIP_LINKED_ISSUE_IDS = linkedIssueIds.join(",");
  if (wakePayloadJson) env.PAPERCLIP_WAKE_PAYLOAD_JSON = wakePayloadJson;
  for (const [key, value] of Object.entries(envConfig)) {
    if (typeof value === "string") env[key] = value;
  }
  if (!hasExplicitApiKey && authToken) {
    env.PAPERCLIP_API_KEY = authToken;
  }

  const timeoutSec = asNumber(config.timeoutSec, 0);
  const graceSec = asNumber(config.graceSec, 20);
  const effectiveEnv = Object.fromEntries(
    Object.entries({ ...process.env, ...env }).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  const runtimeEnv = ensurePathInEnv(effectiveEnv);
  const resolvedCommand = path.basename(command);
  const loggedEnv = buildInvocationEnvForLogs(env, {
    runtimeEnv,
    includeRuntimeKeys: ["HOME"],
    resolvedCommand,
  });

  const runtimeSessionParams = parseObject(runtime.sessionParams);
  const runtimeSessionId = asString(runtimeSessionParams.sessionId, runtime.sessionId ?? "");
  const canResumeSession = runtimeSessionId.length > 0;
  const sessionId = canResumeSession ? runtimeSessionId : null;

  const templateData = {
    agentId: agent.id,
    companyId: agent.companyId,
    runId,
    company: { id: agent.companyId },
    agent,
    run: { id: runId, source: "on_demand" },
    context,
  };
  const wakePrompt = renderPaperclipWakePrompt(context.paperclipWake, { resumedSession: Boolean(sessionId) });
  const renderedPrompt = renderTemplate(promptTemplate, templateData);
  const prompt = joinPromptSections([wakePrompt, renderedPrompt]);
  const promptMetrics = {
    promptChars: prompt.length,
    wakePromptChars: wakePrompt.length,
    heartbeatPromptChars: renderedPrompt.length,
  };

  const buildArgs = (resumeSessionId: string | null, currentPrompt: string) => {
    const args: string[] = ["chat", "--no-interactive"];
    if (model) args.push("--model", model);
    if (dangerouslySkipPermissions) {
      args.push("--trust-all-tools");
    }

    const extraArgs = (() => {
      const fromExtraArgs = asStringArray(config.extraArgs);
      if (fromExtraArgs.length > 0) return fromExtraArgs;
      return asStringArray(config.args);
    })();
    if (extraArgs.length > 0) args.push(...extraArgs);

    args.push(currentPrompt);

    if (resumeSessionId) {
      args.push("--resume-id", resumeSessionId);
    }
    return args;
  };

  const runAttempt = async (resumeSessionId: string | null, attemptPrompt: string) => {
    const args = buildArgs(resumeSessionId, attemptPrompt);
    if (onMeta) {
      await onMeta({
        adapterType: "kiro_local",
        command: resolvedCommand,
        cwd,
        commandArgs: args.map((value, index) => (
          index === args.length - 1 ? `<prompt ${attemptPrompt.length} chars>` : value
        )),
        env: loggedEnv,
        prompt: attemptPrompt,
        promptMetrics,
        context,
      });
    }

    const proc = await runChildProcess(runId, command, args, {
      cwd,
      env,
      timeoutSec,
      graceSec,
      onLog,
    });
    const credits = extractCreditsFromKiroOutput(proc.stdout, proc.stderr);
    const summary = extractKiroPlainTextOutput(proc.stdout, proc.stderr);
    return { proc, summary, credits };
  };

  const toResult = (
    attempt: { proc: RunProcessResult; summary: string; credits: number | null },
    clearSessionOnMissingSession = false,
  ): AdapterExecutionResult => {
    if (attempt.proc.timedOut) {
      return {
        exitCode: attempt.proc.exitCode,
        signal: attempt.proc.signal,
        timedOut: true,
        errorMessage: `Timed out after ${timeoutSec}s`,
        clearSession: Boolean(clearSessionOnMissingSession),
      };
    }

    const stderrLine = firstNonEmptyLine(attempt.proc.stderr);
    const stdoutLine = firstNonEmptyLine(attempt.proc.stdout);
    const failureEvidence = [stderrLine, stdoutLine].filter(Boolean).join("\n");
    if (
      (attempt.proc.exitCode ?? 0) !== 0 ||
      KIRO_AUTH_REQUIRED_RE.test(failureEvidence) ||
      /not\s+logged\s+in|login\s+required|authentication\s+required|unauthorized/i.test(failureEvidence)
    ) {
      return {
        exitCode: attempt.proc.exitCode,
        signal: attempt.proc.signal,
        timedOut: false,
        errorMessage: stderrLine || stdoutLine || `Kiro exited with code ${attempt.proc.exitCode ?? -1}`,
        clearSession: Boolean(clearSessionOnMissingSession),
        resultJson: { stdout: attempt.proc.stdout, stderr: attempt.proc.stderr },
      };
    }

    const parsed = parseObject(
      parseJson(
        attempt.proc.stdout,
      ),
    );

    const usage =
      parsed && typeof parsed.usage === "object" && parsed.usage !== null
        ? {
            inputTokens: asNumber((parsed.usage as Record<string, unknown>).input_tokens, 0),
            cachedInputTokens: asNumber((parsed.usage as Record<string, unknown>).cache_read_input_tokens, 0),
            outputTokens: asNumber((parsed.usage as Record<string, unknown>).output_tokens, 0),
          }
        : { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

    const costUsd = attempt.credits ?? 0;

    return {
      exitCode: attempt.proc.exitCode,
      signal: attempt.proc.signal,
      timedOut: false,
      errorMessage: null,
      usage,
      sessionId: null,
      sessionParams: null,
      sessionDisplayId: null,
      provider: "aws",
      model: "",
      billingType: "subscription",
      costUsd,
      resultJson: parsed ?? { stdout: attempt.proc.stdout, stderr: attempt.proc.stderr },
      summary: attempt.summary,
      clearSession: Boolean(clearSessionOnMissingSession),
    };
  };

  try {
    const initial = await runAttempt(sessionId ?? null, prompt);
    if (
      sessionId &&
      !initial.proc.timedOut &&
      (initial.proc.exitCode ?? 0) !== 0 &&
      isKiroUnknownSessionError(initial.proc.stdout, initial.proc.stderr)
    ) {
      await onLog(
        "stdout",
        `[paperclip] Kiro resume session "${sessionId}" is unavailable; retrying with a fresh session.\n`,
      );
      const retry = await runAttempt(null, prompt);
      return toResult(retry, true);
    }

    return toResult(initial);
  } finally {
    // Cleanup handlers can be added here if needed (e.g. temp skills dir)
  }
}
