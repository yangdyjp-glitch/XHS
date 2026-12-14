// Do not relay raw CLI output, signed links or exception payloads to the overview.
const reasons = {
  restricted: ["平台要求验证或限制访问", "请在对应创作账号完成平台要求的验证，确认可以查看笔记后再重试。"],
  duplicate: ["该笔记已登记", "请核对重复链接及所属运营账号，保留已有数据。"],
  link: ["未解析出笔记 ID", "在帖子管理重试短链接，仍失败时补充原笔记完整链接。"],
  title: ["标题超过 200 字", "重试后将保留标题前 200 字，原笔记不变。"],
  empty: ["创作者后台未返回笔记数据", "核对所选 Chrome 资料、创作账号和笔记可见性，刷新创作者后台后重试。"],
  metadata: ["未识别到标题或发布时间", "请确认原笔记已发布、当前创作账号能查看笔记详情，再重试。"],
  auth: ["创作者登录或权限校验失败", "切换到有权限的 Chrome 资料，登录对应创作者账号并刷新后台。"],
  network: ["连接中断或请求超时", "检查网络、本地助手和浏览器扩展的连接，恢复后仅重试失败项。"],
  cover: ["首图上传失败", "请检查图片格式和上传服务后重试。"],
  limit: ["平台暂时限制请求", "请稍后再试，避免连续发起批量同步。"],
  validation: ["返回的数据格式不符合要求", "核对发布时间、指标和封面格式后重试。"],
  other: ["助手或同步服务未完成处理", "检查本地助手版本、Chrome 资料与网络，重试后仍异常请联系管理员。"],
} as const;

export function syncIssue(error: unknown, externalNoteId?: string | null) {
  const raw = String(error ?? "");
  const key = (Object.keys(reasons) as Array<keyof typeof reasons>).find(k => raw === reasons[k][0]) ?? (
    /SECURITY_BLOCK|CAPTCHA|安全验证|风险控制|访问受限/i.test(raw) ? "restricted" :
    /已登记|重复链接/.test(raw) ? "duplicate" :
    /noteId is required|笔记\s*ID|短链接/i.test(raw) ? "link" :
    /title/i.test(raw) && /too_big|200/.test(raw) ? "title" :
    /EMPTY_RESULT|returned no (?:data|detail)|未返回有效数据|没有返回这篇笔记|后台未返回笔记数据/i.test(raw) ? "empty" :
    /标题或发布时间|发布时间无效/.test(raw) ? "metadata" :
    /首图上传/.test(raw) ? "cover" :
    /429|rate.limit|频繁|限流/i.test(raw) ? "limit" :
    /401|403|AUTH_REQUIRED|LOGIN_REQUIRED|not.logged.in|login.required|请先登录|登录失效|未登录|无权|权限不足/i.test(raw) ? "auth" :
    /timed?\s*out|超时|failed to fetch|network|ECONN|ENOTFOUND|未连接|无法连接|daemon/i.test(raw) ? "network" :
    /invalid_|too_big|too_small|ZodError|validation/i.test(raw) ? "validation" : "other"
  );
  const [reason, advice] = reasons[key];
  const action = key === "link" && externalNoteId && /^[0-9a-f]{24}$/i.test(externalNoteId)
    ? "笔记 ID 已补齐，请登录对应的创作账号，点击“仅重试失败项”。" : advice;
  return { key, reason, action, message: (action === advice ? reason : "上次同步未解析出笔记 ID") + "。" + action };
}
