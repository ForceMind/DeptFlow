import { z } from "zod";
import {
  cookieHeader,
  login,
  logout,
  organizationsForUser,
  requireUser,
} from "../../../server/auth";
import {
  errorResponse,
  guardOrigin,
  HttpError,
  json,
  readJson,
} from "../../../server/http";

export const runtime = "nodejs";
const credentials = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().max(200),
  })
  .strict();
function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    return noStore(
      json({ user, organizations: await organizationsForUser(user.id) }),
    );
  } catch (error) {
    return noStore(errorResponse(error));
  }
}
export async function POST(request: Request): Promise<Response> {
  try {
    guardOrigin(request);
    const parsed = credentials.safeParse(await readJson(request));
    if (!parsed.success) throw new HttpError(400, "请输入有效邮箱和密码。");
    const result = await login(
      request,
      parsed.data.email,
      parsed.data.password,
    );
    const response = json({
      user: result.user,
      organizations: await organizationsForUser(result.user.id),
    });
    response.headers.set("Set-Cookie", cookieHeader(request, result.token));
    return noStore(response);
  } catch (error) {
    return noStore(errorResponse(error));
  }
}
export async function DELETE(request: Request): Promise<Response> {
  try {
    guardOrigin(request);
    await logout(request);
    const response = json({ ok: true });
    response.headers.set("Set-Cookie", cookieHeader(request, "", true));
    return noStore(response);
  } catch (error) {
    return noStore(errorResponse(error));
  }
}
