import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import {
  asString,
  parseObject,
  ensurePathInEnv,
} from "@paperclipai/adapter-utils/server-utils";
import {
  ensureAdapterExecutionTargetCommandResolvable,
  maybeRunSandboxInstallCommand,
  ensureAdapterExecutionTargetDirectory,
  runAdapterExecutionTargetProcess,
  describeAdapterExecutionTarget,
  resolveAdapterExecutionTargetCwd,
} from "@paperclipai/adapter-utils/execution-target";
import path from "node:path";

function summarizeStatus(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
  if (checks.some((check) => check.level === "error")) return "fail";
  if (checks.some((check) => check.level === "warn")) return "warn";
  return "pass";
}

function firstNonEmptyLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const config = parseObject(ctx.config);
  const command = asString(config.command, "kiro-cli");
  const target = ctx.executionTarget ?? null;
  const targetIsRemote = target?.kind === "remote";
  const cwd = resolveAdapterExecutionTargetCwd(target, asString(config.cwd, ""), process.cwd());
  const targetLabel = targetIsRemote
    ? ctx.environmentName ?? describeAdapterExecutionTarget(target)
    : null;
  const runId = `kiro-envtest-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const now = new Date().toISOString();

  if (targetLabel) {
    checks.push({
      code: "kiro_environment_target",
      level: "info",
      message: `Probing inside environment: ${targetLabel}`,
    });
  }

  try {
    await ensureAdapterExecutionTargetDirectory(runId, target, cwd, {
      cwd,
      env: {},
      createIfMissing: true,
    });
    checks.push({
      code: "kiro_cwd_valid",
      level: "info",
      message: `Working directory is valid: ${cwd}`,
    });
  } catch (err) {
    checks.push({
      code: "kiro_cwd_invalid",
      level: "error",
      message: err instanceof Error ? err.message : "Invalid working directory",
      detail: cwd,
    });
  }

  const envConfig = parseObject(config.env);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(envConfig)) {
    if (typeof value === "string") env[key] = value;
  }
  const runtimeEnv = ensurePathInEnv({ ...process.env, ...env });

  const installCheck = await maybeRunSandboxInstallCommand({
    runId,
    target,
    adapterKey: "kiro",
    detectCommand: command,
    env,
  });
  if (installCheck) checks.push(installCheck);

  try {
    await ensureAdapterExecutionTargetCommandResolvable(command, target, cwd, runtimeEnv);
    checks.push({
      code: "kiro_command_resolvable",
      level: "info",
      message: `Command is executable: ${command}`,
    });
  } catch (err) {
    checks.push({
      code: "kiro_command_unresolvable",
      level: "error",
      message: err instanceof Error ? err.message : "Command is not executable",
      detail: command,
    });
  }

  const canRunProbe =
    checks.every((check) => check.code !== "kiro_cwd_invalid" && check.code !== "kiro_command_unresolvable");
  if (canRunProbe) {
    try {
      const probe = await runAdapterExecutionTargetProcess(
        runId,
        target,
        command,
        ["--version"],
        {
          cwd,
          env,
          timeoutSec: 15,
          graceSec: 5,
          onLog: async () => {},
        },
      );
      const versionOutput = firstNonEmptyLine(probe.stdout || probe.stderr);
      if (versionOutput) {
        checks.push({
          code: "kiro_cli_version",
          level: "info",
          message: "Kiro CLI version detected",
          detail: versionOutput,
        });
      } else {
        checks.push({
          code: "kiro_cli_version_unknown",
          level: "warn",
          message: "Kiro CLI returned no version output.",
        });
      }
    } catch (err) {
      checks.push({
        code: "kiro_cli_version_failed",
        level: "warn",
        message: "Could not determine Kiro CLI version",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    adapterType: "kiro_local",
    status: summarizeStatus(checks),
    checks,
    testedAt: now,
  };
}
