import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('API & Scalar Docs Smoke Tests', () => {
  const app = createApp();

  it('serves health check', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ok');
  });

  it('serves OpenAPI 3.1 JSON and Scalar documentation page', async () => {
    const specRes = await request(app).get('/api/openapi.json');
    expect(specRes.status).toBe(200);
    expect(specRes.body.openapi).toBe('3.1.0');
    expect(specRes.body.info.title).toBe('dicarikan API');

    const docsRes = await request(app).get('/api/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.text.toLowerCase()).toContain('scalar');
  });

  it('rejects unauthenticated requests to protected endpoints with 401', async () => {
    const searchesRes = await request(app).get('/api/searches');
    expect(searchesRes.status).toBe(401);
    expect(searchesRes.body.error.code).toBe('UNAUTHORIZED');

    const templatesRes = await request(app).get('/api/templates');
    expect(templatesRes.status).toBe(401);
  });

  it('validates register input with Zod and returns 400', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'A',
      email: 'not-an-email',
      password: '123'
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});
