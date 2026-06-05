import type { TranscriptEntry } from "@paperclipai/adapter-utils";

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function parseJson(value: string): Record<string, unknown> | null {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const KIRO_RESPONSE_START_RE = /^(?:>\s|Hello|Hi|Sure|Here|I can|Let me|The |This |Based|To |I'll|I will|Here's|Let's|Now |First|Let me |I'm |I am |We |Our )/i;
const KIRO_CREDITS_RE = /^Credits:\s*([\d.]+)/i;
const KIRO_TIME_RE = /^Time:\s*([\d.]+)/i;
const KIRO_ERROR_RE = /^(?:error|Error|ERR|FAIL|fail|not found|unauthorized|login required|Monthly request limit|limits reset)/i;

function classifyKiroPlainTextLine(line: string): "response" | "credits" | "time" | "error" | "noise" | "unknown" {
  const trimmed = line.trim();
  if (!trimmed) return "noise";
  if (KIRO_CREDITS_RE.test(trimmed)) return "credits";
  if (KIRO_TIME_RE.test(trimmed)) return "time";
  if (KIRO_ERROR_RE.test(trimmed)) return "error";
  if (KIRO_RESPONSE_START_RE.test(trimmed)) return "response";
  return "unknown";
}

export function parseKiroStdoutLine(line: string, ts: string): TranscriptEntry[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  const entry = parseJson(trimmed);
  if (entry) {
    const type = asString(entry.type, "");
    if (type === "system" && asString(entry.subtype, "") === "init") {
      return [{
        kind: "init",
        ts,
        model: asString(entry.model, ""),
        sessionId: asString(entry.session_id, ""),
      }];
    }
    if (type === "assistant") {
      const message = parseObject(entry.message);
      const content = Array.isArray(message.content) ? message.content : [];
      const entries: TranscriptEntry[] = [];
      for (const block of content) {
        if (typeof block !== "object" || block === null || Array.isArray(block)) continue;
        const b = block as Record<string, unknown>;
        const blockType = asString(b.type, "");
        if (blockType === "text") {
          const text = asString(b.text, "");
          if (text) entries.push({ kind: "assistant", ts, text });
        } else if (blockType === "thinking") {
          const text = asString(b.thinking, "");
          if (text) entries.push({ kind: "thinking", ts, text });
        } else if (blockType === "tool_use") {
          const name = asString(b.name, "unknown");
          const input = parseObject(b.input);
          entries.push({
            kind: "tool_call",
            ts,
            name,
            input: input ?? {},
          });
        }
      }
      return entries.length > 0 ? entries : [{ kind: "stdout", ts, text: trimmed }];
    }
    if (type === "user") {
      const message = parseObject(entry.message);
      const content = Array.isArray(message.content) ? message.content : [];
      const entries: TranscriptEntry[] = [];
      for (const block of content) {
        if (typeof block !== "object" || block === null || Array.isArray(block)) continue;
        const b = block as Record<string, unknown>;
        const blockType = asString(b.type, "");
        if (blockType === "tool_result") {
          const contentVal = b.content;
          let text = "";
          if (typeof contentVal === "string") {
            text = contentVal;
          } else if (Array.isArray(contentVal)) {
            text = contentVal.map((part) => {
              if (typeof part === "object" && part !== null && !Array.isArray(part)) {
                const p = part as Record<string, unknown>;
                if (typeof p.text === "string") return p.text;
              }
              return "";
            }).join("");
          }
          const isError = b.is_error === true;
          entries.push({
            kind: "tool_result",
            ts,
            toolUseId: asString(b.tool_use_id, ""),
            content: text,
            isError,
          });
        }
      }
      return entries.length > 0 ? entries : [{ kind: "user", ts, text: trimmed }];
    }
    if (type === "result") {
      const usageObj = parseObject(entry.usage);
      const inputTokens = asNumber(usageObj.input_tokens, 0);
      const outputTokens = asNumber(usageObj.output_tokens, 0);
      const cachedTokens = asNumber(usageObj.cache_read_input_tokens, 0);
      const costUsd = typeof entry.total_cost_usd === "number" && Number.isFinite(entry.total_cost_usd)
        ? entry.total_cost_usd
        : 0;
      const subtype = asString(entry.subtype, "");
      const isError = entry.is_error === true;
      const resultText = asString(entry.result, "");
      const errors = Array.isArray(entry.errors) ? entry.errors.map((e) => {
        if (typeof e === "string") return e;
        if (typeof e === "object" && e !== null && !Array.isArray(e)) {
          const obj = e as Record<string, unknown>;
          return asString(obj.message, "") || asString(obj.error, "") || JSON.stringify(obj);
        }
        return String(e);
      }).filter(Boolean) : [];

      return [{
        kind: "result",
        ts,
        text: resultText,
        inputTokens,
        outputTokens,
        cachedTokens,
        costUsd,
        subtype,
        isError,
        errors,
      }];
    }
  }

  const classification = classifyKiroPlainTextLine(trimmed);
  if (classification === "credits") {
    const match = trimmed.match(/^Credits:\s*([\d.]+)/i);
    const cost = match ? parseFloat(match[1]) : 0;
    return [{
      kind: "result",
      ts,
      text: trimmed,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      costUsd: Number.isFinite(cost) ? cost : 0,
      subtype: "credits",
      isError: false,
      errors: [],
    }];
  }
  if (classification === "error") {
    return [{
      kind: "result",
      ts,
      text: trimmed,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      subtype: "error",
      isError: true,
      errors: [trimmed],
    }];
  }
  if (classification === "response") {
    const cleaned = trimmed.replace(/^>\s*/, "").trim();
    if (cleaned) {
      return [{ kind: "assistant", ts, text: cleaned }];
    }
  }
  if (classification === "unknown") {
    return [{ kind: "stdout", ts, text: trimmed }];
  }

  return [];
}
