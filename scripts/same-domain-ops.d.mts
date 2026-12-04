export class OpsError extends Error {
  readonly status: number;
  readonly code: string;
}

export function beginMaintenanceAudit(request: Request): {
  requestId: string;
  authorized: (actor: string) => void;
  finish: (status: number) => void;
};

export function sameDomainOperation(
  directory: string,
  instanceId: string,
  request: Request,
  readInput: () => Promise<unknown>,
  liveStatus: () => Promise<{ version: string; health: { app: string; database: string } }>,
  onAuthorized?: (actor: string) => void,
): Promise<{ status: number; value: unknown }>;
