import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    VOTE_SESSION_DURATION_MS,
    isSessionExpired,
    getPeriodKey,
    getVotingWindow,
    getCandidates,
    openVoteSession,
    closeVoteSession,
    closeExpiredVoteSessions,
    getActiveSession,
    castVote,
} from '@/app/lib/top-recipe-vote';

// Mock Prisma
vi.mock('@/app/lib/prismadb', () => {
    const mockPrisma = {
        recipe: {
            findMany: vi.fn(),
            findUnique: vi.fn(),
            update: vi.fn(),
        },
        recipeVoteSession: {
            findUnique: vi.fn(),
            findFirst: vi.fn(),
            findMany: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
        },
        recipeVote: {
            findUnique: vi.fn(),
            upsert: vi.fn(),
            groupBy: vi.fn(),
            delete: vi.fn(),
        },
    };
    return {
        default: mockPrisma,
        ...mockPrisma,
    };
});

// Mock sendNotification
vi.mock('@/app/actions/sendNotification', () => ({
    default: vi.fn(),
}));

// Mock Axiom logger
vi.mock('@/app/lib/axiom/server', () => ({
    logger: {
        info: vi.fn(),
        error: vi.fn(),
    },
}));

// Mock Redis cache
vi.mock('@/app/lib/redis', () => ({
    redisCache: {
        del: vi.fn().mockResolvedValue(1),
        incr: vi.fn().mockResolvedValue(1),
    },
}));

import prisma from '@/app/lib/prismadb';
import { redisCache } from '@/app/lib/redis';
import sendNotification from '@/app/actions/sendNotification';

describe('Top Recipe Vote Business Logic', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(prisma.recipeVoteSession.findMany).mockResolvedValue([]);
        vi.mocked(prisma.recipeVoteSession.updateMany).mockResolvedValue({
            count: 1,
        } as any);
        process.env = {
            ...originalEnv,
            BADGE_FORGE_URL: 'http://badgeforge',
            BADGE_FORGE_API_KEY: 'test-api-key',
        };
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: () => Promise.resolve({ status: 'success' }),
        }) as any;
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    describe('isSessionExpired', () => {
        it('should return false for closed sessions', () => {
            const startedAt = new Date('2026-12-01T00:00:00.000Z');
            const now = new Date('2026-12-03T00:00:00.000Z');
            expect(isSessionExpired({ status: 'closed', startedAt }, now)).toBe(
                false
            );
        });

        it('should return false before 24 hours have elapsed', () => {
            const startedAt = new Date('2026-12-01T22:55:23.000Z');
            const now = new Date(
                startedAt.getTime() + VOTE_SESSION_DURATION_MS - 1000
            );
            expect(isSessionExpired({ status: 'voting', startedAt }, now)).toBe(
                false
            );
        });

        it('should return true at or after 24 hours have elapsed', () => {
            const startedAt = new Date('2026-12-01T22:55:23.000Z');
            const exact = new Date(
                startedAt.getTime() + VOTE_SESSION_DURATION_MS
            );
            const after = new Date('2026-12-03T04:06:09.000Z');
            expect(
                isSessionExpired({ status: 'voting', startedAt }, exact)
            ).toBe(true);
            expect(
                isSessionExpired({ status: 'voting', startedAt }, after)
            ).toBe(true);
        });
    });

    describe('getPeriodKey', () => {
        it('should return correct format for week category', () => {
            const date = new Date('2026-06-22T12:00:00.000Z'); // A Monday in ISO week 26
            expect(getPeriodKey('week', date)).toBe('2026-W26');
        });

        it('should return correct format for month category', () => {
            const date = new Date('2026-06-22T12:00:00.000Z');
            expect(getPeriodKey('month', date)).toBe('2026-06');
        });

        it('should return correct format for year category', () => {
            const date = new Date('2026-06-22T12:00:00.000Z');
            expect(getPeriodKey('year', date)).toBe('2026');
        });
    });

    describe('getVotingWindow', () => {
        it('should return correct week start and end dates', () => {
            const targetDate = new Date('2026-06-22T12:00:00.000Z');
            const window = getVotingWindow('week', targetDate);

            expect(window.start.getDay()).toBe(1); // Monday
            expect(window.end.getDay()).toBe(0); // Sunday
        });

        it('should return correct month start and end dates', () => {
            const targetDate = new Date('2026-06-22T12:00:00.000Z');
            const window = getVotingWindow('month', targetDate);

            expect(window.start.getDate()).toBe(1); // 1st
            expect(window.end.getDate()).toBe(30); // 30th of June
        });
    });

    describe('getCandidates', () => {
        it('should query recipes within the correct window ordered by likes', async () => {
            const mockRecipes = [{ id: '1' }, { id: '2' }];
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce(
                mockRecipes as any
            );

            const refDate = new Date('2026-06-22T12:00:00.000Z'); // Monday
            const candidates = await getCandidates('week', refDate);

            expect(candidates).toEqual(mockRecipes as any);
            expect(prisma.recipe.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    orderBy: { numLikes: 'desc' },
                    take: 10,
                })
            );
        });
    });

    describe('openVoteSession', () => {
        it('should return existing session if already opened', async () => {
            const mockSession = { id: 'existing-123' };
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(mockSession as any);

            const session = await openVoteSession(
                'week',
                new Date('2026-06-22T12:00:00.000Z')
            );
            expect(session).toEqual(mockSession as any);
            expect(prisma.recipeVoteSession.create).not.toHaveBeenCalled();
        });

        it('should return null if there are fewer than 4 candidates', async () => {
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(null);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: '1' },
                { id: '2' },
            ] as any);

            const session = await openVoteSession(
                'week',
                new Date('2026-06-22T12:00:00.000Z')
            );
            expect(session).toBeNull();
            expect(prisma.recipeVoteSession.create).not.toHaveBeenCalled();
        });

        it('should create new session if 4 or more candidates exist', async () => {
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(null);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: '1' },
                { id: '2' },
                { id: '3' },
                { id: '4' },
            ] as any);
            const mockSession = { id: 'new-123' };
            vi.mocked(prisma.recipeVoteSession.create).mockResolvedValueOnce(
                mockSession as any
            );

            const session = await openVoteSession(
                'week',
                new Date('2026-06-22T12:00:00.000Z')
            );
            expect(session).toEqual(mockSession as any);
            expect(prisma.recipeVoteSession.create).toHaveBeenCalled();
        });

        it('should close stale expired sessions in the same category before opening a new one', async () => {
            const staleSession = {
                id: 'stale-week',
                category: 'week',
                periodKey: '2026-W24',
                candidates: ['r1', 'r2'],
                status: 'voting',
                startedAt: new Date('2026-06-15T01:17:00.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findMany).mockResolvedValueOnce([
                staleSession,
            ] as any);
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r1', _count: { recipeId: 2 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany)
                .mockResolvedValueOnce([
                    { id: 'r1', numLikes: 10, userId: 'u1', title: 'R1' },
                ] as any)
                .mockResolvedValueOnce([
                    { id: '1' },
                    { id: '2' },
                    { id: '3' },
                    { id: '4' },
                ] as any);
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(null);
            vi.mocked(prisma.recipeVoteSession.create).mockResolvedValueOnce({
                id: 'new-week',
            } as any);

            const refDate = new Date('2026-06-22T01:17:00.000Z');
            const session = await openVoteSession('week', refDate);

            expect(prisma.recipeVoteSession.updateMany).toHaveBeenCalledWith({
                where: { id: 'stale-week', status: 'voting' },
                data: expect.objectContaining({
                    status: 'closed',
                    winnerId: 'r1',
                }),
            });
            expect(session).toEqual({ id: 'new-week' });
        });
    });

    describe('closeVoteSession', () => {
        it('should count votes, tie-break by likes, close session atomically and award badge', async () => {
            const mockSession = {
                id: 'session-123',
                category: 'week',
                periodKey: '2026-W25',
                candidates: ['r1', 'r2', 'r3', 'r4'],
                status: 'voting',
                startedAt: new Date('2026-06-21T01:17:00.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findFirst).mockResolvedValueOnce(
                mockSession as any
            );

            // Votes count: r1 has 2 votes, r2 has 2 votes, r3 has 1 vote, r4 has 0
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r1', _count: { recipeId: 2 } },
                { recipeId: 'r2', _count: { recipeId: 2 } },
                { recipeId: 'r3', _count: { recipeId: 1 } },
            ] as any);

            // Candidate details: r2 has more likes than r1 (tie breaker winner)
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: 'r1', numLikes: 10, userId: 'user-a' },
                { id: 'r2', numLikes: 15, userId: 'user-b' },
                { id: 'r3', numLikes: 5, userId: 'user-c' },
                { id: 'r4', numLikes: 2, userId: 'user-d' },
            ] as any);

            const refDate = new Date('2026-06-22T12:00:00.000Z');
            const result = await closeVoteSession('week', refDate);

            expect(result).toEqual({
                ...mockSession,
                status: 'closed',
                winnerId: 'r2',
                closedAt: refDate,
            });
            expect(prisma.recipeVoteSession.updateMany).toHaveBeenCalledWith({
                where: { id: 'session-123', status: 'voting' },
                data: {
                    status: 'closed',
                    winnerId: 'r2',
                    closedAt: refDate,
                },
            });
            expect(prisma.recipe.update).toHaveBeenCalledWith({
                where: { id: 'r2' },
                data: {
                    categories: ['Award-Winning'],
                },
            });
            expect(redisCache.del).toHaveBeenCalledWith('recipe:r2');
            expect(redisCache.incr).toHaveBeenCalledWith(
                'recipes:global:version'
            );
            expect(global.fetch).toHaveBeenCalledWith(
                'http://badgeforge/award-top-recipe',
                expect.objectContaining({
                    method: 'POST',
                    body: JSON.stringify({
                        category: 'week',
                        user_id: 'user-b',
                        recipe_id: 'r2',
                    }),
                })
            );
        });

        it('should close an open session from a previous period even when executed on a much later date', async () => {
            // Nov 2026 voting opened on Dec 1, close executed on Jan 5, 2027
            const oldMonthSession = {
                id: 'session-2026-11',
                category: 'month',
                periodKey: '2026-11',
                candidates: ['r1', 'r2'],
                status: 'voting',
                startedAt: new Date('2026-12-01T22:55:23.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findFirst).mockResolvedValueOnce(
                oldMonthSession as any
            );
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r1', _count: { recipeId: 5 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: 'r1', numLikes: 20, userId: 'user-a', title: 'Winner' },
                { id: 'r2', numLikes: 10, userId: 'user-b', title: 'RunnerUp' },
            ] as any);

            const lateCloseDate = new Date('2027-01-05T10:00:00.000Z');
            const result = await closeVoteSession('month', lateCloseDate);

            expect(result?.status).toBe('closed');
            expect(result?.periodKey).toBe('2026-11');
            expect(result?.winnerId).toBe('r1');
            expect(prisma.recipeVote.groupBy).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        category: 'month',
                        periodKey: '2026-11',
                    }),
                })
            );
            expect(sendNotification).toHaveBeenCalledWith(
                expect.objectContaining({
                    params: expect.objectContaining({
                        category: 'month',
                        periodKey: '2026-11',
                    }),
                })
            );
        });

        it('should not duplicate side effects if another request closed the session concurrently', async () => {
            const mockSession = {
                id: 'session-race',
                category: 'month',
                periodKey: '2026-11',
                candidates: ['r1'],
                status: 'voting',
                startedAt: new Date('2026-12-01T01:17:00.000Z'),
            };
            const alreadyClosed = {
                ...mockSession,
                status: 'closed',
                winnerId: 'r1',
                closedAt: new Date('2026-12-02T01:17:01.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findFirst).mockResolvedValueOnce(
                mockSession as any
            );
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r1', _count: { recipeId: 3 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: 'r1', numLikes: 10, userId: 'user-a', title: 'Winner' },
            ] as any);
            // Simulate lost CAS race
            vi.mocked(
                prisma.recipeVoteSession.updateMany
            ).mockResolvedValueOnce({ count: 0 } as any);
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(alreadyClosed as any);

            const result = await closeVoteSession(
                'month',
                new Date('2026-12-02T01:17:02.000Z')
            );

            expect(result).toEqual(alreadyClosed);
            expect(prisma.recipe.update).not.toHaveBeenCalled();
            expect(global.fetch).not.toHaveBeenCalled();
            expect(sendNotification).not.toHaveBeenCalled();
        });

        it.each(['week', 'month', 'year'] as const)(
            'should add Award-Winning category to %s winner preserving existing categories',
            async (category) => {
                const mockSession = {
                    id: `session-${category}`,
                    category,
                    periodKey: '2026-05',
                    candidates: ['r1', 'r2'],
                    status: 'voting',
                    startedAt: new Date('2026-06-21T01:17:00.000Z'),
                };
                vi.mocked(
                    prisma.recipeVoteSession.findFirst
                ).mockResolvedValueOnce(mockSession as any);
                vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                    { recipeId: 'r1', _count: { recipeId: 3 } },
                ] as any);
                vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                    {
                        id: 'r1',
                        numLikes: 10,
                        userId: 'user-a',
                        categories: ['Desserts', 'Vegetarian'],
                    },
                    {
                        id: 'r2',
                        numLikes: 5,
                        userId: 'user-b',
                        categories: ['Pasta'],
                    },
                ] as any);

                await closeVoteSession(
                    category,
                    new Date('2026-06-22T12:00:00.000Z')
                );

                expect(prisma.recipe.update).toHaveBeenCalledWith({
                    where: { id: 'r1' },
                    data: {
                        categories: ['Desserts', 'Vegetarian', 'Award-Winning'],
                    },
                });
                expect(redisCache.del).toHaveBeenCalledWith('recipe:r1');
                expect(redisCache.incr).toHaveBeenCalledWith(
                    'recipes:global:version'
                );
            }
        );

        it('should not add duplicate Award-Winning category if winner already has it (case-insensitive)', async () => {
            const mockSession = {
                id: 'session-month',
                category: 'month',
                periodKey: '2026-05',
                candidates: ['r1', 'r2'],
                status: 'voting',
                startedAt: new Date('2026-06-21T01:17:00.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findFirst).mockResolvedValueOnce(
                mockSession as any
            );
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r1', _count: { recipeId: 4 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                {
                    id: 'r1',
                    numLikes: 20,
                    userId: 'user-a',
                    categories: ['Desserts', 'award-winning'],
                },
                {
                    id: 'r2',
                    numLikes: 5,
                    userId: 'user-b',
                    categories: ['Pasta'],
                },
            ] as any);

            await closeVoteSession(
                'month',
                new Date('2026-06-22T12:00:00.000Z')
            );

            expect(prisma.recipe.update).not.toHaveBeenCalled();
            expect(redisCache.del).not.toHaveBeenCalled();
            expect(redisCache.incr).not.toHaveBeenCalled();
            expect(prisma.recipeVoteSession.updateMany).toHaveBeenCalled();
        });
    });

    describe('closeExpiredVoteSessions', () => {
        it('should close all open sessions older than 24 hours across categories', async () => {
            const now = new Date('2026-12-03T04:06:09.000Z');
            const expiredMonth = {
                id: 'session-month-11',
                category: 'month',
                periodKey: '2026-11',
                candidates: ['r1'],
                status: 'voting',
                startedAt: new Date('2026-12-01T22:55:23.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findMany).mockResolvedValueOnce([
                expiredMonth,
            ] as any);
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r1', _count: { recipeId: 7 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: 'r1', numLikes: 12, userId: 'u1', title: 'Best Dish' },
            ] as any);

            const closed = await closeExpiredVoteSessions(now);

            expect(prisma.recipeVoteSession.findMany).toHaveBeenCalledWith({
                where: {
                    status: 'voting',
                    startedAt: {
                        lte: new Date(now.getTime() - VOTE_SESSION_DURATION_MS),
                    },
                },
                orderBy: { startedAt: 'asc' },
            });
            expect(closed).toHaveLength(1);
            expect(closed[0]).toMatchObject({
                id: 'session-month-11',
                status: 'closed',
                winnerId: 'r1',
            });
        });

        it('should return empty array when no expired sessions exist', async () => {
            vi.mocked(prisma.recipeVoteSession.findMany).mockResolvedValueOnce(
                []
            );

            const closed = await closeExpiredVoteSessions(
                new Date('2026-12-02T10:00:00.000Z')
            );

            expect(closed).toEqual([]);
            expect(prisma.recipeVoteSession.updateMany).not.toHaveBeenCalled();
        });

        it('should isolate failures and still close other expired sessions', async () => {
            const now = new Date('2026-12-03T10:00:00.000Z');
            const expiredSessions = [
                {
                    id: 'session-fail',
                    category: 'week',
                    periodKey: '2026-W48',
                    candidates: ['r1'],
                    status: 'voting',
                    startedAt: new Date('2026-12-01T00:00:00.000Z'),
                },
                {
                    id: 'session-ok',
                    category: 'month',
                    periodKey: '2026-11',
                    candidates: ['r2'],
                    status: 'voting',
                    startedAt: new Date('2026-12-01T01:00:00.000Z'),
                },
            ];
            vi.mocked(prisma.recipeVoteSession.findMany).mockResolvedValueOnce(
                expiredSessions as any
            );
            vi.mocked(prisma.recipeVote.groupBy)
                .mockRejectedValueOnce(new Error('DB transient error'))
                .mockResolvedValueOnce([
                    { recipeId: 'r2', _count: { recipeId: 7 } },
                ] as any);
            vi.mocked(prisma.recipe.findMany)
                .mockResolvedValueOnce([] as any)
                .mockResolvedValueOnce([
                    {
                        id: 'r2',
                        numLikes: 15,
                        userId: 'u2',
                        title: 'Winning Dish',
                    },
                ] as any);

            const closed = await closeExpiredVoteSessions(now);

            expect(closed).toHaveLength(1);
            expect(closed[0]).toMatchObject({
                id: 'session-ok',
                status: 'closed',
                winnerId: 'r2',
            });
        });
    });

    describe('getActiveSession', () => {
        it('should return an open session directly if it has not expired', async () => {
            const openSession = {
                id: 'session-open',
                category: 'month',
                periodKey: '2026-11',
                candidates: ['r1'],
                status: 'voting',
                startedAt: new Date('2026-12-01T22:55:23.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findFirst).mockResolvedValueOnce(
                openSession as any
            );

            const result = await getActiveSession(
                'month',
                new Date('2026-12-02T10:00:00.000Z')
            );

            expect(result).toEqual(openSession);
            expect(prisma.recipeVoteSession.updateMany).not.toHaveBeenCalled();
        });

        it('should lazily auto-close an expired open session even if GitHub cron jobs never ran', async () => {
            const expiredSession = {
                id: 'session-month-stuck',
                category: 'month',
                periodKey: '2026-11',
                candidates: ['r1', 'r2'],
                status: 'voting',
                startedAt: new Date('2026-12-01T22:55:23.000Z'),
            };
            vi.mocked(prisma.recipeVoteSession.findFirst).mockResolvedValueOnce(
                expiredSession as any
            );
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'r2', _count: { recipeId: 4 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: 'r1', numLikes: 5, userId: 'u1', title: 'Dish 1' },
                { id: 'r2', numLikes: 8, userId: 'u2', title: 'Dish 2' },
            ] as any);

            const now = new Date('2026-12-03T04:06:09.000Z');
            const result = await getActiveSession('month', now);

            expect(result).toMatchObject({
                id: 'session-month-stuck',
                status: 'closed',
                winnerId: 'r2',
                closedAt: now,
            });
            expect(prisma.recipeVoteSession.updateMany).toHaveBeenCalledWith({
                where: { id: 'session-month-stuck', status: 'voting' },
                data: {
                    status: 'closed',
                    winnerId: 'r2',
                    closedAt: now,
                },
            });
        });
    });

    describe('castVote', () => {
        it('should throw an error if session is not found', async () => {
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(null);

            await expect(
                castVote('user-1', 'session-1', 'recipe-1')
            ).rejects.toThrow('Vote session not found');
        });

        it('should throw an error if voting is closed', async () => {
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce({
                id: 'session-1',
                status: 'closed',
            } as any);

            await expect(
                castVote('user-1', 'session-1', 'recipe-1')
            ).rejects.toThrow('Voting is closed for this session');
        });

        it('should auto-close and reject vote if voting session has expired', async () => {
            const expiredSession = {
                id: 'session-expired',
                status: 'voting',
                category: 'month',
                periodKey: '2026-11',
                candidates: ['recipe-1', 'recipe-2'],
                startedAt: new Date('2026-12-01T01:17:00.000Z'),
            };
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(expiredSession as any);
            vi.mocked(prisma.recipeVote.groupBy).mockResolvedValueOnce([
                { recipeId: 'recipe-1', _count: { recipeId: 2 } },
            ] as any);
            vi.mocked(prisma.recipe.findMany).mockResolvedValueOnce([
                { id: 'recipe-1', numLikes: 10, userId: 'u1', title: 'Dish 1' },
                { id: 'recipe-2', numLikes: 5, userId: 'u2', title: 'Dish 2' },
            ] as any);

            const now = new Date('2026-12-02T05:00:00.000Z');
            await expect(
                castVote('user-1', 'session-expired', 'recipe-1', now)
            ).rejects.toThrow('Voting is closed for this session');

            expect(prisma.recipeVoteSession.updateMany).toHaveBeenCalledWith({
                where: { id: 'session-expired', status: 'voting' },
                data: {
                    status: 'closed',
                    winnerId: 'recipe-1',
                    closedAt: now,
                },
            });
            expect(prisma.recipeVote.upsert).not.toHaveBeenCalled();
        });

        it('should throw an error if recipe is not a candidate', async () => {
            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce({
                id: 'session-1',
                status: 'voting',
                candidates: ['recipe-2', 'recipe-3'],
            } as any);

            await expect(
                castVote('user-1', 'session-1', 'recipe-1')
            ).rejects.toThrow('Recipe is not a candidate in this session');
        });

        it('should delete existing vote (undo) if voting for the same recipe', async () => {
            const mockSession = {
                id: 'session-1',
                status: 'voting',
                category: 'week',
                periodKey: '2026-W26',
                candidates: ['recipe-1'],
            };
            const mockExistingVote = {
                id: 'vote-1',
                recipeId: 'recipe-1',
            };

            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(mockSession as any);
            vi.mocked(prisma.recipeVote.findUnique).mockResolvedValueOnce(
                mockExistingVote as any
            );
            vi.mocked(prisma.recipeVote.delete).mockResolvedValueOnce(
                mockExistingVote as any
            );

            const result = await castVote('user-1', 'session-1', 'recipe-1');

            expect(result).toBeNull();
            expect(prisma.recipeVote.delete).toHaveBeenCalledWith({
                where: { id: 'vote-1' },
            });
        });

        it('should upsert vote if voting for a different recipe', async () => {
            const mockSession = {
                id: 'session-1',
                status: 'voting',
                category: 'week',
                periodKey: '2026-W26',
                candidates: ['recipe-1', 'recipe-2'],
            };
            const mockExistingVote = {
                id: 'vote-1',
                recipeId: 'recipe-2',
            };
            const mockNewVote = {
                id: 'vote-1',
                recipeId: 'recipe-1',
            };

            vi.mocked(
                prisma.recipeVoteSession.findUnique
            ).mockResolvedValueOnce(mockSession as any);
            vi.mocked(prisma.recipeVote.findUnique).mockResolvedValueOnce(
                mockExistingVote as any
            );
            vi.mocked(prisma.recipeVote.upsert).mockResolvedValueOnce(
                mockNewVote as any
            );

            const result = await castVote('user-1', 'session-1', 'recipe-1');

            expect(result).toEqual(mockNewVote as any);
            expect(prisma.recipeVote.upsert).toHaveBeenCalledWith(
                expect.objectContaining({
                    update: expect.objectContaining({ recipeId: 'recipe-1' }),
                })
            );
        });
    });
});
