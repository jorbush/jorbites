import { NextResponse } from 'next/server';
import { Redis as UpstashRedis } from '@upstash/redis';
import prisma from '@/app/lib/prismadb';
import { redis } from '@/app/lib/redis';
import { logger } from '@/app/lib/axiom/server';
import {
    internalServerError,
    unauthorizedResponse,
} from '@/app/utils/apiErrors';
import { safeCompareSecret } from '@/app/utils/cryptoUtils';
import packageJson from '@/package.json';

export const dynamic = 'force-dynamic';

const CHECK_TIMEOUT_MS = 3000;

export type DependencyCheckStatus = 'ok' | 'error' | 'disabled';

export interface DependencyCheckResult {
    status: DependencyCheckStatus;
    latencyMs?: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`Timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        promise
            .then((value) => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch((error) => {
                clearTimeout(timer);
                reject(error);
            });
    });
}

async function checkMongoDb(): Promise<DependencyCheckResult> {
    const startedAt = Date.now();
    try {
        await withTimeout(prisma.$runCommandRaw({ ping: 1 }), CHECK_TIMEOUT_MS);
        return {
            status: 'ok',
            latencyMs: Date.now() - startedAt,
        };
    } catch (error: unknown) {
        logger.error('Health check failed: MongoDB', {
            error: error instanceof Error ? error.message : String(error),
        });
        return {
            status: 'error',
            latencyMs: Date.now() - startedAt,
        };
    }
}

async function checkRedis(): Promise<DependencyCheckResult> {
    if (!process.env.REDIS_URL && process.env.NODE_ENV !== 'production') {
        return { status: 'disabled' };
    }

    const startedAt = Date.now();
    try {
        const pong = await withTimeout(redis.ping(), CHECK_TIMEOUT_MS);
        return {
            status: pong === 'PONG' ? 'ok' : 'error',
            latencyMs: Date.now() - startedAt,
        };
    } catch (error: unknown) {
        logger.error('Health check failed: Redis', {
            error: error instanceof Error ? error.message : String(error),
        });
        return {
            status: 'error',
            latencyMs: Date.now() - startedAt,
        };
    }
}

async function checkUpstash(): Promise<DependencyCheckResult> {
    const hasUpstash =
        Boolean(process.env.UPSTASH_REDIS_REST_URL) &&
        Boolean(process.env.UPSTASH_REDIS_REST_TOKEN);

    if (!hasUpstash) {
        return { status: 'disabled' };
    }

    const startedAt = Date.now();
    try {
        const client = UpstashRedis.fromEnv();
        const pong = await withTimeout(client.ping(), CHECK_TIMEOUT_MS);
        return {
            status: pong === 'PONG' ? 'ok' : 'error',
            latencyMs: Date.now() - startedAt,
        };
    } catch (error: unknown) {
        logger.error('Health check failed: Upstash Redis', {
            error: error instanceof Error ? error.message : String(error),
        });
        return {
            status: 'error',
            latencyMs: Date.now() - startedAt,
        };
    }
}

export async function GET(request: Request) {
    const expectedKey = process.env.HEALTH_CHECK_API_KEY;

    if (!expectedKey) {
        logger.error('HEALTH_CHECK_API_KEY is not configured on server');
        return internalServerError('HEALTH_CHECK_API_KEY is not configured');
    }

    const authHeader = request.headers.get('authorization');
    const apiKeyHeader = request.headers.get('x-api-key');

    let providedToken: string | null = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        providedToken = authHeader.slice(7).trim();
    } else if (apiKeyHeader) {
        providedToken = apiKeyHeader.trim();
    }

    if (!safeCompareSecret(providedToken, expectedKey)) {
        return unauthorizedResponse('Invalid health check API key');
    }

    const [mongodb, redisCheck, upstash] = await Promise.all([
        checkMongoDb(),
        checkRedis(),
        checkUpstash(),
    ]);

    const checks = {
        mongodb,
        redis: redisCheck,
        upstash,
    };

    const mongoDown = mongodb.status === 'error';
    const auxiliaryDown =
        redisCheck.status === 'error' || upstash.status === 'error';

    const status = mongoDown ? 'error' : auxiliaryDown ? 'degraded' : 'ok';
    const httpStatus = mongoDown ? 503 : 200;

    return NextResponse.json(
        {
            status,
            service: 'jorbites',
            version: packageJson.version,
            timestamp: new Date().toISOString(),
            checks,
        },
        {
            status: httpStatus,
            headers: {
                'Cache-Control': 'no-store',
            },
        }
    );
}
