export type Failure = { status: number; message: string; code?: string };
export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  if (!response.ok) {
    const data: { error?: string; code?: string } = await response.json().catch(() => ({}));
    throw {
      status: response.status,
      message: data.error || `请求失败（${response.status}）`,
      code: data.code,
    } satisfies Failure;
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}
export function errorText(error: unknown): string {
  const failure = error as Failure;
  if (failure.status === 403)
    return `没有权限执行此操作。${failure.message || ""} 请联系管理员或返回上一级。`;
  if (failure.status === 404)
    return `记录不存在或已被删除。${failure.message || ""} 请返回列表刷新。`;
  if (failure.status === 409)
    return `数据已发生变化。${failure.message || ""} 请重新加载后再操作。`;
  return failure.message || "网络请求失败，请检查连接后重试。";
}
