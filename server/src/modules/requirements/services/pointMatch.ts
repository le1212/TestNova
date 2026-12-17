/** 需求点分类/端归属的纯匹配逻辑（不依赖数据库）：路由与迁移共用，迁移不能触碰 db 模块。 */

export type EndpointRef = { id: number; name: string };

export type NormalizedCategory = {
  /** 规范化后的纯分类（可继续含页面语义，但不含端） */
  category: string;
  /** 从分类名中识别出的端；未识别为 null */
  endpointId: number | null;
  /** 是否发生了拆分（供调用方决定是否记录审计） */
  changed: boolean;
};

const SEPARATOR = /\s*[/／|｜>›、]\s*/;

/** 端名去掉结尾「端」作为匹配词（「运营管理端」→「运营管理」），过短的词不参与匹配避免误伤。 */
function endpointToken(endpoint: EndpointRef): string {
  return String(endpoint.name || '').replace(/端$/, '').trim();
}

function matchEndpoint(part: string, endpoints: EndpointRef[]): EndpointRef | null {
  const text = part.trim();
  if (text.length < 2) return null;
  return endpoints
    .map((endpoint) => ({ endpoint, token: endpointToken(endpoint) }))
    .filter((item) => item.token.length >= 2 && (text.includes(item.token) || item.token.includes(text)))
    .sort((a, b) => b.token.length - a.token.length)[0]?.endpoint || null;
}

/** 在任意文本（文档名、分类名）中匹配项目端，规则与分类规范化保持一致。 */
export function matchEndpointInText(text: string, endpoints: EndpointRef[]): EndpointRef | null {
  return matchEndpoint(String(text || ''), endpoints);
}

/**
 * 拆分混写的分类名。只有出现分隔符且其中一段能匹配到项目端时才拆分，避免误改正常分类。
 * @example normalizeCategory('门店 Web 端 / 员工管理', endpoints) → { category: '员工管理', endpointId: 门店Web端id }
 */
export function normalizeCategory(raw: string | null | undefined, endpoints: EndpointRef[]): NormalizedCategory {
  const text = String(raw || '').trim();
  if (!text || !endpoints.length) return { category: text, endpointId: null, changed: false };
  const parts = text.split(SEPARATOR).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return { category: text, endpointId: null, changed: false };
  let endpointId: number | null = null;
  const rest: string[] = [];
  for (const part of parts) {
    const matched: EndpointRef | null = endpointId ? null : matchEndpoint(part, endpoints);
    if (matched) endpointId = matched.id;
    else rest.push(part);
  }
  if (!endpointId) return { category: text, endpointId: null, changed: false };
  return { category: rest.join(' / ') || text, endpointId, changed: true };
}
