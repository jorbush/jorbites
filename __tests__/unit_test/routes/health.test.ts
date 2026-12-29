import { expect } from '@jest/globals';
import { NextRequest } from 'next/server';
import { GET as HealthGET } from '@/app/api/health/route';

const mockUpstashPing = jest.fn();

jest.mock('@/app/lib/prismadb', () => ({
    $runCommandRaw: jest.fn(),
}));

jest.mock('@/app/lib/redis', () => ({
    redis: {
        ping: jest.fn(),
    },
}));

jest.mock('@upstash/redis', () => ({
    Redis: {
        fromEnv: jest.fn(() => ({
            ping: mockUpstashPing,
        })),
    },
}));

import prisma from '@/app/lib/prismadb';
import { redis } from '@/app/lib/redis';

describe('Health API Route Tests', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env = {
            ...originalEnv,
            HEALTH_CHECK_API_KEY: 'super-secret-health-key',
            REDIS_URL: 'redis://localhost:6379',
            UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
            UPSTASH_REDIS_REST_TOKEN: 'upstash-token',
        };
        (prisma.$runCommandRaw as jest.Mock).mockResolvedValue({ ok: 1 });
        (redis.ping as jest.Mock).mockResolvedValue('PONG');
        mockUpstashPing.mockResolvedValue('PONG');
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    it('returns 500 when HEALTH_CHECK_API_KEY is not configured', async () => {
        delete process.env.HEALTH_CHECK_API_KEY;

        const request = new NextRequest('http://localhost:3000/api/health', {
            method: 'GET',
        });

        const response = await HealthGET(request);
        const data = await response.json();

        expect(response.status).toBe(500);
        expect(data.error).toBe('HEALTH_CHECK_API_KEY is not configured');
    });

    it('returns 401 when API key header is missing or wrong', async () => {
        const noHeaderReq = new NextRequest(
            'http://localhost:3000/api/health',
            {
                method: 'GET',
            }
        );
        const noHeaderRes = await HealthGET(noHeaderReq);
        expect(noHeaderRes.status).toBe(401);

        const wrongKeyReq = new NextRequest(
            'http://localhost:3000/api/health',
            {
                method: 'GET',
                headers: { 'x-api-key': 'wrong-key' },
            }
        );
        const wrongKeyRes = await HealthGET(wrongKeyReq);
        expect(wrongKeyRes.status).toBe(401);
    });

    it('returns 200 ok with X-API-Key when all dependencies are healthy', async () => {
        const request = new NextRequest('http://localhost:3000/api/health', {
            method: 'GET',
            headers: { 'x-api-key': 'super-secret-health-key' },
        });

        const response = await HealthGET(request);
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(data.status).toBe('ok');
        expect(data.service).toBe('jorbites');
        expect(typeof data.version).toBe('string');
        expect(data.checks.mongodb.status).toBe('ok');
        expect(data.checks.redis.status).toBe('ok');
        expect(data.checks.upstash.status).toBe('ok');
    });

    it('accepts Authorization Bearer token as well', async () => {
        const request = new NextRequest('http://localhost:3000/api/health', {
            method: 'GET',
            headers: { Authorization: 'Bearer super-secret-health-key' },
        });

        const response = await HealthGET(request);
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(data.status).toBe('ok');
    });

    it('returns 200 degraded when Redis fails while MongoDB is healthy', async () => {
        (redis.ping as jest.Mock).mockRejectedValue(
            new Error('ECONNREFUSED redis://internal-secret')
        );

        const request = new NextRequest('http://localhost:3000/api/health', {
            method: 'GET',
            headers: { 'x-api-key': 'super-secret-health-key' },
        });

        const response = await HealthGET(request);
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(data.status).toBe('degraded');
        expect(data.checks.mongodb.status).toBe('ok');
        expect(data.checks.redis.status).toBe('error');
        expect(JSON.stringify(data)).not.toContain('internal-secret');
    });

    it('returns 503 error when MongoDB fails without leaking raw error details', async () => {
        (prisma.$runCommandRaw as jest.Mock).mockRejectedValue(
            new Error('MongoServerSelectionError: mongodb+srv://secret-host')
        );

        const request = new NextRequest('http://localhost:3000/api/health', {
            method: 'GET',
            headers: { 'x-api-key': 'super-secret-health-key' },
        });

        const response = await HealthGET(request);
        const data = await response.json();

        expect(response.status).toBe(503);
        expect(data.status).toBe('error');
        expect(data.checks.mongodb.status).toBe('error');
        expect(JSON.stringify(data)).not.toContain('secret-host');
    });

    it('reports disabled for Redis and Upstash when unconfigured in non-production', async () => {
        delete process.env.REDIS_URL;
        delete process.env.UPSTASH_REDIS_REST_URL;
        delete process.env.UPSTASH_REDIS_REST_TOKEN;

        const request = new NextRequest('http://localhost:3000/api/health', {
            method: 'GET',
            headers: { 'x-api-key': 'super-secret-health-key' },
        });

        const response = await HealthGET(request);
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(data.status).toBe('ok');
        expect(data.checks.mongodb.status).toBe('ok');
        expect(data.checks.redis.status).toBe('disabled');
        expect(data.checks.upstash.status).toBe('disabled');
    });
});
