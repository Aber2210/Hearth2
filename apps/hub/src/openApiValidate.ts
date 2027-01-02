// Deterministic structural checks for the generated OpenAPI 3.1 document (F15-03 / WU-173): no external
// parser dependency, usable from tests or tooling to catch hand-catalog drift before serving the document.
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const AUTH_KINDS = new Set(['public', 'authenticated', 'owner', 'owner-or-caregiver']);

const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const checkRef = (
  schema: Record<string, unknown> | null,
  schemas: Record<string, unknown> | null,
  where: string,
  errors: string[],
): void => {
  const ref = schema?.$ref;
  if (typeof ref !== 'string' || !ref.startsWith('#/components/schemas/')) return;
  const name = ref.slice('#/components/schemas/'.length);
  if (!schemas || !(name in schemas)) errors.push(`${where} 引用未知 schema：${name}`);
};

/** Validate an OpenAPI document object; returns Chinese problem descriptions, empty when clean. */
export function validateOpenApiDocument(doc: unknown): string[] {
  const errors: string[] = [];
  const root = asObject(doc);
  if (!root) return ['文档根必须是对象'];
  if (root.openapi !== '3.1.0') errors.push('openapi 必须为 3.1.0');
  const info = asObject(root.info);
  if (!info || typeof info.title !== 'string' || info.title.trim() === ''
    || typeof info.version !== 'string' || info.version.trim() === '') {
    errors.push('info.title/info.version 缺失');
  }
  const servers = root.servers;
  if (!Array.isArray(servers) || servers.length === 0
    || !servers.every((server) => typeof asObject(server)?.url === 'string')) {
    errors.push('servers 至少 1 项且 url 为字符串');
  }
  if (!Array.isArray(root.security) || root.security.length === 0) errors.push('security 必须为非空数组');
  const tags = new Set<string>();
  if (!Array.isArray(root.tags) || root.tags.length === 0) {
    errors.push('tags 必须为非空数组');
  } else {
    for (const [index, tag] of root.tags.entries()) {
      const name = asObject(tag)?.name;
      if (typeof name !== 'string' || name.trim() === '') errors.push(`tags[${index}].name 缺失`);
      else if (tags.has(name)) errors.push(`标签重复：${name}`);
      else tags.add(name);
    }
  }
  const components = asObject(root.components);
  const schemas = asObject(components?.schemas);
  if (!schemas) errors.push('components.schemas 缺失');
  if (!asObject(components?.securitySchemes)) errors.push('components.securitySchemes 缺失');
  const paths = asObject(root.paths);
  if (!paths || Object.keys(paths).length === 0) errors.push('paths 必须为非空对象');
  const seenOps = new Set<string>();
  if (paths) {
    for (const [path, rawItem] of Object.entries(paths)) {
      if (!path.startsWith('/')) errors.push(`${path} 路径必须以 / 开头`);
      const item = asObject(rawItem);
      if (!item) {
        errors.push(`${path} 路径项必须为对象`);
        continue;
      }
      const methods = Object.keys(item).filter((key) => HTTP_METHODS.has(key));
      if (methods.length === 0) errors.push(`${path} 没有 HTTP 方法`);
      for (const method of methods) {
        const op = asObject(item[method]);
        const where = `${method.toUpperCase()} ${path}`;
        if (!op) {
          errors.push(`${where} 操作必须为对象`);
          continue;
        }
        const operationId = typeof op.operationId === 'string' ? op.operationId.trim() : '';
        if (operationId === '') errors.push(`${where} 缺 operationId`);
        else if (seenOps.has(operationId)) errors.push(`operationId 重复：${operationId}`);
        else seenOps.add(operationId);
        const opTags = Array.isArray(op.tags) ? op.tags : [];
        if (opTags.length === 0) errors.push(`${where} tags 为空`);
        else for (const tag of opTags) {
          if (typeof tag !== 'string' || !tags.has(tag)) errors.push(`${where} 使用未声明标签：${String(tag)}`);
        }
        if (typeof op.summary !== 'string' || op.summary.trim() === '') errors.push(`${where} summary 为空`);
        if (typeof op.description !== 'string' || op.description.trim() === '') errors.push(`${where} description 为空`);
        const auth = op['x-hearth-auth'];
        if (typeof auth !== 'string' || !AUTH_KINDS.has(auth)) errors.push(`${where} x-hearth-auth 不合法`);
        const action = op['x-hearth-action'];
        if (action !== undefined && (typeof action !== 'string' || action.trim() === '')) {
          errors.push(`${where} x-hearth-action 必须为非空字符串`);
        }
        if (method === 'post' && auth !== 'public' && action === undefined) errors.push(`${where} 非公开 POST 缺 x-hearth-action`);
        if (auth === 'public') {
          if (!Array.isArray(op.security) || op.security.length !== 0) errors.push(`${where} 公开路由 security 必须为 []`);
        } else if (op.security !== undefined) errors.push(`${where} 非公开路由不应声明 security`);

        const params: { p: Record<string, unknown>; i: number }[] = [];
        if (op.parameters !== undefined && !Array.isArray(op.parameters)) errors.push(`${where} parameters 必须为数组`);
        else if (Array.isArray(op.parameters)) {
          for (const [index, raw] of op.parameters.entries()) {
            const p = asObject(raw);
            if (!p) errors.push(`${where} parameters[${index}] 非对象`);
            else params.push({ p, i: index });
          }
        }
        const seenParams = new Set<string>();
        for (const { p, i } of params) {
          const name = p.name;
          const location = p.in;
          if (typeof name !== 'string' || name === '' || typeof location !== 'string' || location === '') {
            errors.push(`${where} parameters[${i}] 缺 name/in`);
            continue;
          }
          const key = `${location}:${name}`;
          if (seenParams.has(key)) errors.push(`${where} 参数重复：${key}`);
          seenParams.add(key);
          if (location === 'path' && p.required !== true) errors.push(`${where} 路径参数 ${name} 必须 required:true`);
          if (location === 'path' && !path.includes(`{${name}}`)) errors.push(`${where} 路径参数 ${name} 不在路径模板中`);
        }
        for (const match of path.matchAll(/\{([^}]+)\}/g)) {
          const name = match[1] ?? '';
          if (!params.some(({ p }) => p.in === 'path' && p.name === name)) errors.push(`${where} 缺路径参数声明：${name}`);
        }

        const responses = asObject(op.responses);
        if (!responses) errors.push(`${where} responses 缺失`);
        else {
          if (!asObject(responses['200'])) errors.push(`${where} 缺 200 响应`);
          if (!asObject(responses.default)) errors.push(`${where} 缺 default 响应`);
          if (auth !== 'public' && !asObject(responses['401'])) errors.push(`${where} 缺 401 响应`);
          if ((auth === 'owner' || auth === 'owner-or-caregiver') && !asObject(responses['403'])) errors.push(`${where} 缺 403 响应`);
          if (auth === 'public' && (responses['401'] !== undefined || responses['403'] !== undefined)) errors.push(`${where} 公开路由不应声明 401/403`);
          const okResponse = asObject(responses['200']);
          const okContent = asObject(okResponse?.content);
          if (okResponse && okContent && !('application/json' in okContent) && !('text/plain' in okContent) && !('text/csv' in okContent) && !('text/html' in okContent)) {
            errors.push(`${where} 200 响应缺 application/json、text/plain、text/csv 或 text/html`);
          }
          for (const [code, raw] of Object.entries(responses)) {
            const content = asObject(asObject(raw)?.content);
            if (!content) continue;
            for (const [type, media] of Object.entries(content)) {
              checkRef(asObject(asObject(media)?.schema), schemas, `${where} ${code}/${type}`, errors);
            }
          }
        }

        if (op.requestBody !== undefined) {
          const body = asObject(op.requestBody);
          if (!body) errors.push(`${where} requestBody 必须为对象`);
          else {
            const content = asObject(body.content);
            if (!content || !('application/json' in content)) errors.push(`${where} requestBody 缺 application/json`);
            else for (const media of Object.values(content)) {
              checkRef(asObject(asObject(media)?.schema), schemas, `${where} requestBody`, errors);
            }
          }
        }
      }
    }
  }
  return errors;
}
