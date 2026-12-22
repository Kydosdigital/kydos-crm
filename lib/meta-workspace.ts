export function ownsSharedMetaConnection(workspaceId: string) {
  return workspaceId !== "" && workspaceId === process.env.META_WORKSPACE_ID;
}
