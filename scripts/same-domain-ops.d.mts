export class OpsError extends Error {
  readonly status: number;
  readonly code: string;
}

export function sameDomainOperation(
  directory: string,
  instanceId: string,
  request: Request,
  readInput: () => Promise<unknown>,
  liveStatus: () => Promise<{ version: string; health: { app: string; database: string } }>,
): Promise<{ status: number; value: unknown }>;
