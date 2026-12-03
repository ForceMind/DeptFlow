import { requireUser } from "../../../../../server/auth";
import {
  errorResponse,
  guardOrigin,
  HttpError,
  json,
  readJson,
} from "../../../../../server/http";
import { executeWork } from "../../../../../server/work/service";
import { members } from "../../../../../server/work/members";
import { plans } from "../../../../../server/work/plans";
import { dashboard } from "../../../../../server/work/dashboard";
import { planVersions } from "../../../../../server/work/plan-versions";
import { deliveries } from "../../../../../server/work/deliveries";
import { reports, reportSummaries } from "../../../../../server/work/reports";
import { reportImports } from "../../../../../server/work/report-imports";
import { reportAnalysis } from "../../../../../server/work/report-analysis";
import { aiSettings } from "../../../../../server/work/ai-settings";
import { aiProbe } from "../../../../../server/work/ai-probes";
import { aiAssignments, aiProfiles } from "../../../../../server/work/ai-profiles";
import { joinLinks, reviewJoinApplications } from "../../../../../server/work/organization-join";
import {
  parseInput,
  parseWorkPath,
  validId,
} from "../../../../../server/work/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ orgId: string; resource: string[] }> };
async function handle(request: Request, context: Context): Promise<Response> {
  try {
    if (request.method !== "GET") guardOrigin(request);
    const user = await requireUser(request);
    const { orgId, resource } = await context.params;
    if (!validId(orgId)) throw new HttpError(404, "未找到资源");
    if (resource[0] === "join-links")
      return json(await joinLinks(request, user.id, orgId, resource), resource.length === 1 && request.method === "POST" ? 201 : 200);
    if (resource[0] === "join-applications")
      return json(await reviewJoinApplications(request, user.id, orgId, resource));
    if (resource[0] === "ai-settings" && resource.length === 1)
      return json(await aiSettings(request, user.id, orgId));
    if (resource[0] === "ai" && resource.length === 2 && (resource[1] === "model-list" || resource[1] === "model-test"))
      return json(await aiProbe(request, user.id, orgId, resource[1]));
    if (resource[0] === "ai" && resource[1] === "profiles")
      return json(await aiProfiles(request, user.id, orgId, resource.slice(1)), resource.length === 2 && request.method === "POST" ? 201 : 200);
    if (resource[0] === "ai" && resource[1] === "assignments")
      return json(await aiAssignments(request, user.id, orgId, resource.slice(1)));
    if (resource[0] === "workspaces" && resource[2] === "report-analysis")
      return json(await reportAnalysis(request, user.id, orgId, resource));
    if (resource[0] === "workspaces" && resource[2] === "report-imports")
      return json(await reportImports(request, user.id, orgId, resource), 201);
    if (resource[0] === "workspaces" && resource[2] === "reports")
      return json(await reports(request, user.id, orgId, resource), request.method === "POST" ? 201 : 200);
    if (resource[0] === "workspaces" && resource[2] === "report-summaries")
      return json(await reportSummaries(request, user.id, orgId, resource), request.method === "POST" ? 201 : 200);
    if (resource[0] === "workspaces" && resource[2] === "plan-versions")
      return json(await planVersions(request, user.id, orgId, resource), request.method === "POST" ? 201 : 200);
    if (resource[0] === "workspaces" && resource[2] === "projects" && resource[4] === "tasks" && resource[6] === "deliveries")
      return json(await deliveries(request, user.id, orgId, resource), request.method === "POST" ? 201 : 200);
    if (resource[0] === "members")
      return json(
        await members(request, user.id, orgId, resource),
        request.method === "POST" ? 201 : 200,
      );
    if (resource[0] === "dashboard" && resource.length === 1) {
      if (request.method !== "GET")
        throw new HttpError(405, "此资源不支持该操作");
      return json(await dashboard(user.id, orgId));
    }
    if (resource[0] === "workspaces" && resource[2] === "plans")
      return json(
        await plans(request, user.id, orgId, resource),
        request.method === "POST" ? 201 : 200,
      );
    const path = parseWorkPath(resource);
    if (
      path.collection
        ? !["GET", "POST"].includes(request.method)
        : !["GET", "PATCH", "DELETE"].includes(request.method)
    )
      throw new HttpError(405, "此资源不支持该操作");
    const input =
      request.method === "GET"
        ? undefined
        : parseInput(path.entity, request.method, await readJson(request));
    const value = await executeWork(
      user.id,
      orgId,
      path,
      request.method,
      input,
    );
    return json(value, request.method === "POST" ? 201 : 200);
  } catch (error) {
    return errorResponse(error);
  }
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
export const PUT = handle;
