import type { AdapterModelProfileDefinition } from "@paperclipai/adapter-utils";

export const type = "kiro_local";
export const label = "Kiro (local)";

export const DEFAULT_KIRO_MODEL = "claude-sonnet-4.6";

export const models = [
  { id: "claude-sonnet-4.6", label: "Claude Sonnet 4.6" },
  { id: "claude-opus-4.6", label: "Claude Opus 4.6" },
  { id: "claude-haiku-4.5", label: "Claude Haiku 4.5" },
];

export const modelProfiles: AdapterModelProfileDefinition[] = [
  {
    key: "cheap",
    label: "Cheap",
    description: "Use Claude Sonnet as the lower-cost Kiro lane while preserving the agent's primary model.",
    adapterConfig: {
      model: "claude-sonnet-4-6",
    },
    source: "adapter_default",
  },
];

export const agentConfigurationDoc = `# kiro_local agent configuration

Adapter: kiro_local

Use when:
- The agent needs to run Kiro CLI locally on the host machine
- You need AWS-backed Claude models through Kiro's subscription
- The task requires Kiro-specific tools (MCP integration, steering files)

Don't use when:
- You need one-shot script execution (use the "process" adapter instead)
- The agent doesn't need conversational context between runs
- Kiro CLI is not installed or authenticated on the host

Core fields:
- cwd (string, optional): default absolute working directory for the agent process
- instructionsFilePath (string, optional): absolute path to a markdown instructions file injected at runtime
- model (string, optional): Kiro model id (see models list for available options)
- promptTemplate (string, optional): run prompt template
- command (string, optional): defaults to "kiro-cli"
- extraArgs (string[], optional): additional CLI args
- env (object, optional): KEY=VALUE environment variables

Operational fields:
- timeoutSec (number, optional): run timeout in seconds
- graceSec (number, optional): SIGTERM grace period in seconds

Notes:
- Kiro CLI must be installed and authenticated (run "kiro-cli login" first)
- Requires Kiro subscription (Pro, Pro+, or Power) for API key authentication
`;
