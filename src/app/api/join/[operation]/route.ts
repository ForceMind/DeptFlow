import { errorResponse, guardOrigin, HttpError, json, readJson } from "../../../../server/http";
import {
  checkJoinLink,
  joinApplicationStatus,
  submitJoinApplication,
} from "../../../../server/work/organization-join";
import { activateJoinApplication } from "../../../../server/work/join-activation";

export const runtime = "nodejs";

type Context = { params: Promise<{ operation: string }> };

export async function POST(request: Request, context: Context): Promise<Response> {
  try {
    guardOrigin(request);
    const { operation } = await context.params;
    if (operation === "link-check")
      return json(await checkJoinLink(await readJson(request, 1024)));
    if (operation === "applications")
      return json(await submitJoinApplication(request, await readJson(request, 4096)), 202);
    if (operation === "application-status")
      return json(await joinApplicationStatus(await readJson(request, 1024)));
    if (operation === "activate")
      return json(await activateJoinApplication(await readJson(request, 4096)), 201);
    throw new HttpError(404, "未找到资源。");
  } catch (error) {
    return errorResponse(error);
  }
}
