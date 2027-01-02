// F15-03 OpenAPI document validator (WU-173): the generated document is structurally clean and mutations
// are reported in Chinese without needing an external OpenAPI parser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOpenApiDocument } from '../src/openApi.ts';
import { validateOpenApiDocument } from '../src/openApiValidate.ts';

type Mutable = Record<string, unknown>;

test('F15-03 built OpenAPI document passes structural validation with and without an origin (WU-173)', () => {
  const doc = buildOpenApiDocument();
  assert.deepEqual(validateOpenApiDocument(doc), []);
  assert.deepEqual(validateOpenApiDocument(buildOpenApiDocument('https://home.example')), []);
  assert.deepEqual(validateOpenApiDocument(null), ['文档根必须是对象']);
  assert.deepEqual(validateOpenApiDocument([]), ['文档根必须是对象']);
  assert.deepEqual(validateOpenApiDocument({ ...doc, openapi: '3.0.0' }), ['openapi 必须为 3.1.0']);
});

test('F15-03 validator reports broken references, auth responses and path parameters (WU-173)', () => {
  const clone = (): Mutable => JSON.parse(JSON.stringify(buildOpenApiDocument())) as Mutable;
  const errorsOf = (mutate: (doc: Mutable) => void): string[] => {
    const doc = clone();
    mutate(doc);
    return validateOpenApiDocument(doc);
  };
  const paths = (doc: Mutable): Record<string, Mutable> => doc.paths as Record<string, Mutable>;

  assert.ok(errorsOf((doc) => { delete (paths(doc)['/api/scene'] ?? {}).get; }).some((line) => line.includes('没有 HTTP 方法')));
  assert.ok(errorsOf((doc) => {
    const ack = paths(doc)['/api/alerts/{id}/ack']?.post as Mutable;
    ack.operationId = 'postHealth';
    const health = paths(doc)['/api/health']?.get as Mutable;
    health.operationId = 'postHealth';
  }).some((line) => line.includes('operationId 重复：postHealth')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/health']?.get as Mutable;
    op.tags = ['未知标签'];
  }).some((line) => line.includes('使用未声明标签：未知标签')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/alerts/{id}/ack']?.post as Mutable;
    delete op.parameters;
  }).some((line) => line.includes('缺路径参数声明：id')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/session']?.post as Mutable;
    const responses = op.responses as Mutable;
    delete responses['200'];
    responses['403'] = { description: 'bad' };
  }).some((line) => line.includes('公开路由不应声明 401/403')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/smart-home-placeholder'] ?? {};
    void op;
    const rules = paths(doc)['/api/smarthome/rules']?.post as Mutable;
    const body = rules.requestBody as Mutable;
    const content = body.content as Record<string, Mutable>;
    const schema = content['application/json']?.schema as Mutable;
    schema.$ref = '#/components/schemas/MissingSchema';
  }).some((line) => line.includes('引用未知 schema：MissingSchema')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/health']?.get as Mutable;
    const responses = op.responses as Mutable;
    delete responses['401'];
  }).some((line) => line.includes('缺 401 响应')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/accounts/{id}/revoke']?.post as Mutable;
    const responses = op.responses as Mutable;
    delete responses['403'];
  }).some((line) => line.includes('缺 403 响应')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/health']?.get as Mutable;
    op.security = [];
  }).some((line) => line.includes('非公开路由不应声明 security')));
  assert.ok(errorsOf((doc) => {
    const op = paths(doc)['/api/alerts/ingest']?.post as Mutable;
    delete op['x-hearth-action'];
  }).some((line) => line.includes('非公开 POST 缺 x-hearth-action')));
});
