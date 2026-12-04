import prisma from '@/app/lib/prismadb';
import {
    subWeeks,
    startOfWeek,
    endOfWeek,
    subMonths,
    startOfMonth,
    endOfMonth,
    subYears,
    startOfYear,
    endOfYear,
    getISOWeek,
    getISOWeekYear,
} from 'date-fns';
import { logger } from '@/app/lib/axiom/server';
import { redisCache } from '@/app/lib/redis';
import sendNotification from '@/app/actions/sendNotification';
import { NotificationType } from '@/app/types/notification';
import { RecipeVoteSession } from '@prisma/client';

export const VOTE_SESSION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
const BADGE_FORGE_TIMEOUT_MS = 5000;

export function isSessionExpired(
    session: Pick<RecipeVoteSession, 'status' | 'startedAt'>,
    now: Date = new Date()
): boolean {
    if (session.status !== 'voting' || !session.startedAt) {
        return false;
    }

    const startedAtMs = new Date(session.startedAt).getTime();
    if (Number.isNaN(startedAtMs)) {
        return false;
    }

    return now.getTime() - startedAtMs >= VOTE_SESSION_DURATION_MS;
}

function getTargetDate(category: string, referenceDate: Date): Date {
    switch (category) {
        case 'week':
            return subWeeks(referenceDate, 1);
        case 'month':
            return subMonths(referenceDate, 1);
        case 'year':
            return subYears(referenceDate, 1);
        default:
            throw new Error(`Invalid category: ${category}`);
    }
}

export function getPeriodKey(category: string, date: Date): string {
    switch (category) {
        case 'week': {
            const weekNumber = getISOWeek(date);
            const weekYear = getISOWeekYear(date);
            return `${weekYear}-W${String(weekNumber).padStart(2, '0')}`;
        }
        case 'month': {
            const year = date.getFullYear();
            const month = date.getMonth() + 1;
            return `${year}-${String(month).padStart(2, '0')}`;
        }
        case 'year': {
            return `${date.getFullYear()}`;
        }
        default:
            throw new Error(`Invalid category: ${category}`);
    }
}

export function getVotingWindow(
    category: string,
    targetDate: Date
): { start: Date; end: Date } {
    switch (category) {
        case 'week': {
            return {
                start: startOfWeek(targetDate, { weekStartsOn: 1 }),
                end: endOfWeek(targetDate, { weekStartsOn: 1 }),
            };
        }
        case 'month': {
            return {
                start: startOfMonth(targetDate),
                end: endOfMonth(targetDate),
            };
        }
        case 'year': {
            return {
                start: startOfYear(targetDate),
                end: endOfYear(targetDate),
            };
        }
        default:
            throw new Error(`Invalid category: ${category}`);
    }
}

export async function getCandidates(
    category: string,
    referenceDate: Date = new Date()
) {
    const targetDate = getTargetDate(category, referenceDate);
    const { start, end } = getVotingWindow(category, targetDate);

    const candidates = await prisma.recipe.findMany({
        where: {
            createdAt: {
                gte: start,
                lte: end,
            },
        },
        orderBy: {
            numLikes: 'desc',
        },
        take: 10,
    });

    return candidates;
}

export async function openVoteSession(
    category: string,
    referenceDate: Date = new Date()
) {
    logger.info('lib/top-recipe-vote openVoteSession - start', {
        category,
        referenceDate,
    });

    // Ensure any stale expired session in this category is closed before opening a new one
    await closeExpiredVoteSessions(referenceDate, category);

    const targetDate = getTargetDate(category, referenceDate);
    const periodKey = getPeriodKey(category, targetDate);

    const existingSession = await prisma.recipeVoteSession.findUnique({
        where: {
            category_periodKey: {
                category,
                periodKey,
            },
        },
    });

    if (existingSession) {
        logger.info(
            'lib/top-recipe-vote openVoteSession - session already exists',
            {
                sessionId: existingSession.id,
                category,
                periodKey,
            }
        );
        return existingSession;
    }

    const candidates = await getCandidates(category, referenceDate);

    if (candidates.length < 4) {
        logger.info(
            'lib/top-recipe-vote openVoteSession - not enough candidates',
            {
                category,
                periodKey,
                candidatesCount: candidates.length,
            }
        );
        return null;
    }

    const session = await prisma.recipeVoteSession.create({
        data: {
            category,
            periodKey,
            status: 'voting',
            candidates: candidates.map((c) => c.id),
            startedAt: new Date(),
        },
    });

    logger.info('lib/top-recipe-vote openVoteSession - session created', {
        sessionId: session.id,
        category,
        periodKey,
    });

    await sendNotification({
        type: NotificationType.NEW_VOTATION,
        userEmail: 'all',
        params: {
            category,
            periodKey,
        },
    });

    return session;
}

export async function castVote(
    userId: string,
    sessionId: string,
    recipeId: string,
    referenceDate: Date = new Date()
) {
    logger.info('lib/top-recipe-vote castVote - start', {
        userId,
        sessionId,
        recipeId,
    });

    const session = await prisma.recipeVoteSession.findUnique({
        where: { id: sessionId },
    });

    if (!session) {
        throw new Error('Vote session not found');
    }

    if (session.status !== 'voting') {
        throw new Error('Voting is closed for this session');
    }

    if (isSessionExpired(session, referenceDate)) {
        logger.info(
            'lib/top-recipe-vote castVote - session expired, auto-closing',
            {
                sessionId: session.id,
                category: session.category,
                periodKey: session.periodKey,
            }
        );
        try {
            await finalizeVoteSession(session, referenceDate);
        } catch (closeError: any) {
            logger.error(
                'lib/top-recipe-vote castVote - failed to auto-close expired session',
                {
                    sessionId: session.id,
                    error: closeError.message,
                }
            );
        }
        throw new Error('Voting is closed for this session');
    }

    if (!session.candidates.includes(recipeId)) {
        throw new Error('Recipe is not a candidate in this session');
    }

    const existingVote = await prisma.recipeVote.findUnique({
        where: {
            category_periodKey_userId: {
                category: session.category,
                periodKey: session.periodKey,
                userId,
            },
        },
    });

    if (existingVote && existingVote.recipeId === recipeId) {
        await prisma.recipeVote.delete({
            where: {
                id: existingVote.id,
            },
        });
        logger.info('lib/top-recipe-vote castVote - vote removed/undone', {
            voteId: existingVote.id,
        });
        return null;
    }

    const vote = await prisma.recipeVote.upsert({
        where: {
            category_periodKey_userId: {
                category: session.category,
                periodKey: session.periodKey,
                userId,
            },
        },
        update: {
            recipeId,
            createdAt: new Date(),
        },
        create: {
            category: session.category,
            periodKey: session.periodKey,
            userId,
            recipeId,
        },
    });

    logger.info('lib/top-recipe-vote castVote - success', { voteId: vote.id });
    return vote;
}

export async function finalizeVoteSession(
    session: RecipeVoteSession,
    now: Date = new Date()
): Promise<RecipeVoteSession> {
    if (session.status === 'closed') {
        logger.info(
            'lib/top-recipe-vote finalizeVoteSession - session already closed',
            { sessionId: session.id }
        );
        return session;
    }

    const { category, periodKey } = session;

    // Fetch vote counts and candidate recipes in parallel
    const [voteCounts, recipes] = await Promise.all([
        prisma.recipeVote.groupBy({
            by: ['recipeId'],
            where: {
                category,
                periodKey,
                recipeId: { in: session.candidates },
            },
            _count: {
                recipeId: true,
            },
        }),
        prisma.recipe.findMany({
            where: {
                id: { in: session.candidates },
            },
            include: {
                user: {
                    select: {
                        name: true,
                    },
                },
            },
        }),
    ]);

    // Create a map for quick vote count lookup
    const votesMap: Record<string, number> = {};
    for (const vc of voteCounts) {
        votesMap[vc.recipeId] = vc._count.recipeId;
    }

    // Sort recipes: votes descending, likes descending, id fallback
    const sortedRecipes = recipes.toSorted((a, b) => {
        const votesA = votesMap[a.id] || 0;
        const votesB = votesMap[b.id] || 0;

        if (votesB !== votesA) {
            return votesB - votesA;
        }
        return b.numLikes - a.numLikes;
    });

    const winner = sortedRecipes[0];
    if (!winner) {
        throw new Error('No candidates found to determine a winner');
    }

    // Atomic Compare-And-Set (CAS) update so concurrent cron / lazy-close callers
    // never award badges or send VOTATION_RESULT notifications more than once.
    const casResult = await prisma.recipeVoteSession.updateMany({
        where: {
            id: session.id,
            status: 'voting',
        },
        data: {
            status: 'closed',
            winnerId: winner.id,
            closedAt: now,
        },
    });

    if (casResult.count === 0) {
        logger.info(
            'lib/top-recipe-vote finalizeVoteSession - session already closed concurrently',
            { sessionId: session.id }
        );
        const latestSession = await prisma.recipeVoteSession.findUnique({
            where: { id: session.id },
        });
        return (
            latestSession ?? {
                ...session,
                status: 'closed',
                winnerId: winner.id,
                closedAt: now,
            }
        );
    }

    const updatedSession: RecipeVoteSession = {
        ...session,
        status: 'closed',
        winnerId: winner.id,
        closedAt: now,
    };

    logger.info('lib/top-recipe-vote closeVoteSession - winner determined', {
        sessionId: session.id,
        winnerId: winner.id,
        winnerUserId: winner.userId,
    });

    const winnerCategories = winner.categories ?? [];
    const hasAwardWinning = winnerCategories.some(
        (cat) => cat.toLowerCase() === 'award-winning'
    );

    if (!hasAwardWinning) {
        await prisma.recipe.update({
            where: { id: winner.id },
            data: {
                categories: [...winnerCategories, 'Award-Winning'],
            },
        });

        logger.info(
            'lib/top-recipe-vote closeVoteSession - added Award-Winning category',
            {
                winnerId: winner.id,
            }
        );

        try {
            await Promise.all([
                redisCache.del(`recipe:${winner.id}`),
                redisCache.incr('recipes:global:version'),
            ]);
        } catch (cacheError: any) {
            logger.error(
                'lib/top-recipe-vote closeVoteSession - cache invalidation error',
                {
                    error: cacheError.message,
                    winnerId: winner.id,
                }
            );
        }
    }

    // Award badge via Badge Forge
    try {
        const badgeForgePayload = {
            category,
            user_id: winner.userId,
            recipe_id: winner.id,
        };

        const badgeForgeResponse = await fetch(
            `${process.env.BADGE_FORGE_URL}/award-top-recipe`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-API-Key': process.env.BADGE_FORGE_API_KEY || '',
                },
                body: JSON.stringify(badgeForgePayload),
                cache: 'no-store',
                signal: AbortSignal.timeout(BADGE_FORGE_TIMEOUT_MS),
            }
        );

        if (!badgeForgeResponse.ok) {
            const errorData = await badgeForgeResponse.json().catch(() => ({}));
            logger.error(
                'lib/top-recipe-vote closeVoteSession - badge forge error',
                {
                    status: badgeForgeResponse.status,
                    errorData,
                    winnerUserId: winner.userId,
                }
            );
        } else {
            logger.info(
                'lib/top-recipe-vote closeVoteSession - badge awarded successfully',
                {
                    winnerUserId: winner.userId,
                }
            );
        }
    } catch (error: any) {
        logger.error(
            'lib/top-recipe-vote closeVoteSession - error calling badge forge',
            {
                error: error.message,
                winnerUserId: winner.userId,
            }
        );
    }

    const winnerName = winner.user?.name || 'Chef';
    await sendNotification({
        type: NotificationType.VOTATION_RESULT,
        userEmail: 'all',
        params: {
            category,
            periodKey,
            recipeId: winner.id,
            recipeTitle: winner.title,
            winnerName: winnerName,
        },
    });

    return updatedSession;
}

export async function closeVoteSession(
    category: string,
    referenceDate: Date = new Date()
) {
    logger.info('lib/top-recipe-vote closeVoteSession - start', {
        category,
        referenceDate,
    });

    // Prefer any currently open voting session in this category regardless of
    // what day/period the close trigger runs on.
    const openSession = await prisma.recipeVoteSession.findFirst({
        where: {
            category,
            status: 'voting',
        },
        orderBy: {
            startedAt: 'asc',
        },
    });

    if (openSession) {
        return finalizeVoteSession(openSession, referenceDate);
    }

    // Fall back to checking the current period's session for idempotent reporting
    const targetDate = getTargetDate(category, referenceDate);
    const periodKey = getPeriodKey(category, targetDate);

    const existingSession = await prisma.recipeVoteSession.findUnique({
        where: {
            category_periodKey: {
                category,
                periodKey,
            },
        },
    });

    if (existingSession) {
        logger.info(
            'lib/top-recipe-vote closeVoteSession - session already closed',
            { sessionId: existingSession.id }
        );
        return existingSession;
    }

    logger.info(
        'lib/top-recipe-vote closeVoteSession - no session found to close',
        { category, periodKey }
    );
    return null;
}

export async function closeExpiredVoteSessions(
    referenceDate: Date = new Date(),
    category?: string
): Promise<RecipeVoteSession[]> {
    const expirationCutoff = new Date(
        referenceDate.getTime() - VOTE_SESSION_DURATION_MS
    );

    const expiredSessions = await prisma.recipeVoteSession.findMany({
        where: {
            ...(category ? { category } : {}),
            status: 'voting',
            startedAt: {
                lte: expirationCutoff,
            },
        },
        orderBy: {
            startedAt: 'asc',
        },
    });

    if (expiredSessions.length === 0) {
        logger.info(
            'lib/top-recipe-vote closeExpiredVoteSessions - no expired sessions found',
            { category: category ?? 'all', referenceDate }
        );
        return [];
    }

    const results = await Promise.allSettled(
        expiredSessions.map((session) =>
            finalizeVoteSession(session, referenceDate)
        )
    );

    const closedSessions: RecipeVoteSession[] = [];
    results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
            closedSessions.push(result.value);
            return;
        }
        const session = expiredSessions[index];
        logger.error(
            'lib/top-recipe-vote closeExpiredVoteSessions - failed to close session',
            {
                sessionId: session.id,
                category: session.category,
                periodKey: session.periodKey,
                error:
                    result.reason instanceof Error
                        ? result.reason.message
                        : String(result.reason),
            }
        );
    });

    return closedSessions;
}

export async function getActiveSession(
    category: string,
    referenceDate: Date = new Date()
) {
    logger.info('lib/top-recipe-vote getActiveSession - start', { category });

    const openSession = await prisma.recipeVoteSession.findFirst({
        where: {
            category,
            status: 'voting',
        },
        orderBy: {
            startedAt: 'desc',
        },
    });

    if (openSession) {
        if (isSessionExpired(openSession, referenceDate)) {
            logger.info(
                'lib/top-recipe-vote getActiveSession - open session expired, auto-closing',
                {
                    sessionId: openSession.id,
                    category,
                    periodKey: openSession.periodKey,
                }
            );
            try {
                return await finalizeVoteSession(openSession, referenceDate);
            } catch (error: any) {
                logger.error(
                    'lib/top-recipe-vote getActiveSession - failed to auto-close expired session',
                    {
                        sessionId: openSession.id,
                        error: error.message,
                    }
                );
            }
        } else {
            return openSession;
        }
    }

    const closedSession = await prisma.recipeVoteSession.findFirst({
        where: {
            category,
            status: 'closed',
        },
        orderBy: {
            closedAt: 'desc',
        },
    });

    return closedSession;
}

export async function getSessionDetails(session: RecipeVoteSession | null) {
    if (!session) return null;

    const [candidates, voteCounts, winner] = await Promise.all([
        prisma.recipe.findMany({
            where: {
                id: { in: session.candidates },
            },
            include: {
                user: {
                    select: {
                        name: true,
                        image: true,
                    },
                },
            },
        }),
        prisma.recipeVote.groupBy({
            by: ['recipeId'],
            where: {
                category: session.category,
                periodKey: session.periodKey,
                recipeId: { in: session.candidates },
            },
            _count: {
                recipeId: true,
            },
        }),
        session.winnerId
            ? prisma.recipe.findUnique({
                  where: { id: session.winnerId },
                  include: {
                      user: {
                          select: {
                              name: true,
                              image: true,
                          },
                      },
                  },
              })
            : Promise.resolve(null),
    ]);

    const votesMap: Record<string, number> = {};
    for (const vc of voteCounts) {
        votesMap[vc.recipeId] = vc._count.recipeId;
    }

    return {
        ...session,
        candidates: candidates.map((c) => ({
            ...c,
            voteCount: votesMap[c.id] || 0,
        })),
        winner,
    };
}
