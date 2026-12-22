export function ownsMetaConnection(workspaceId: string) {
  return Boolean(workspaceId && workspaceId === process.env.META_WORKSPACE_ID);
}
