export { execute } from "./execute.js";
export { testEnvironment } from "./test.js";
export { parseKiroStreamJson, isKiroUnknownSessionError, describeKiroFailure } from "./parse.js";

export const sessionCodec = {
  deserialize(raw: unknown) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const sessionId = typeof record.sessionId === "string" && record.sessionId.trim().length > 0
      ? record.sessionId.trim()
      : (typeof record.session_id === "string" && record.session_id.trim().length > 0 ? record.session_id.trim() : null);
    if (!sessionId) return null;
    const cwd = typeof record.cwd === "string" && record.cwd.trim().length > 0 ? record.cwd : null;
    const workspaceId = typeof record.workspaceId === "string" && record.workspaceId.trim().length > 0
      ? record.workspaceId
      : null;
    const repoUrl = typeof record.repoUrl === "string" && record.repoUrl.trim().length > 0
      ? record.repoUrl
      : null;
    const repoRef = typeof record.repoRef === "string" && record.repoRef.trim().length > 0
      ? record.repoRef
      : null;
    return {
      sessionId,
      ...(cwd ? { cwd } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(repoUrl ? { repoUrl } : {}),
      ...(repoRef ? { repoRef } : {}),
    };
  },
  serialize(params: Record<string, unknown> | null) {
    if (!params) return null;
    const sessionId = typeof params.sessionId === "string" && params.sessionId.trim().length > 0
      ? params.sessionId.trim()
      : null;
    if (!sessionId) return null;
    const cwd = typeof params.cwd === "string" && params.cwd.trim().length > 0 ? params.cwd : null;
    return {
      sessionId,
      ...(cwd ? { cwd } : {}),
      ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
      ...(params.repoUrl ? { repoUrl: params.repoUrl } : {}),
      ...(params.repoRef ? { repoRef: params.repoRef } : {}),
    };
  },
  getDisplayId(params: Record<string, unknown> | null) {
    if (!params) return null;
    return typeof params.sessionId === "string" && params.sessionId.trim().length > 0
      ? params.sessionId.trim()
      : null;
  },
};
