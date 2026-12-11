import { NextResponse, after } from 'next/server';
import { emitServerAnalyticsEvent } from '@/app/lib/analytics/server';
import prisma from '@/app/lib/prismadb';
import getCurrentUser from '@/app/actions/getCurrentUser';
import { logger } from '@/app/lib/axiom/server';
import { USER_SELECT_FIELDS } from '@/app/utils/constants';
import {
    unauthorizedResponse,
    internalServerError,
    badRequest,
} from '@/app/utils/apiErrors';
import { invalidateRecipeInclusionsCache } from '@/app/lib/recipeInclusionsCache';

export async function GET() {
    try {
        const currentUser = await getCurrentUser();

        if (!currentUser) {
            return unauthorizedResponse('Unauthorized');
        }

        logger.info('GET /api/lists - start', { userId: currentUser.id });

        const lists = await prisma.list.findMany({
            where: {
                userId: currentUser.id,
            },
            include: {
                user: {
                    select: USER_SELECT_FIELDS,
                },
                recipes: {
                    select: {
                        id: true,
                        title: true,
                        imageSrc: true,
                    },
                    take: 4,
                },
            },
            orderBy: {
                createdAt: 'asc',
            },
        });

        logger.info('GET /api/lists - success', {
            userId: currentUser.id,
            listCount: lists.length,
        });

        const safeLists = lists.map((list: any) => ({
            ...list,
            createdAt: list.createdAt.toISOString(),
            updatedAt: list.updatedAt.toISOString(),
            user: list.user
                ? {
                      ...list.user,
                      createdAt: list.user.createdAt.toISOString(),
                      updatedAt: list.user.updatedAt.toISOString(),
                      emailVerified:
                          list.user.emailVerified?.toISOString() || null,
                  }
                : undefined,
            recipes: list.recipes
                ? list.recipes.map((recipe: any) => ({
                      id: recipe.id,
                      title: recipe.title,
                      imageSrc: recipe.imageSrc,
                  }))
                : [],
        }));

        return NextResponse.json(safeLists);
    } catch (error: any) {
        logger.error('GET /api/lists - error', { error: error.message });
        return internalServerError('Internal Error');
    }
}

export async function POST(request: Request) {
    try {
        const currentUser = await getCurrentUser();

        if (!currentUser) {
            return unauthorizedResponse('Unauthorized');
        }

        logger.info('POST /api/lists - start', { userId: currentUser.id });

        const body = await request.json();
        const { name, isPrivate, recipeId, isDefault } = body;

        if (typeof name !== 'string' || name.trim().length === 0) {
            return badRequest('Missing or invalid name');
        }

        let list;
        let created = true;
        try {
            list = await prisma.list.create({
                data: {
                    name: name.trim(),
                    isPrivate: isPrivate !== undefined ? isPrivate : true,
                    isDefault: isDefault === true,
                    userId: currentUser.id,
                    ...(recipeId && { recipeIds: [recipeId] }),
                },
                include: {
                    user: {
                        select: USER_SELECT_FIELDS,
                    },
                },
            });
        } catch (error: any) {
            if (isDefault) {
                logger.warn(
                    'POST /api/lists - error creating default list, checking if already exists: ',
                    {
                        error: error.message,
                    }
                );
                const existing = await prisma.list.findFirst({
                    where: {
                        userId: currentUser.id,
                        isDefault: true,
                    },
                    include: {
                        user: {
                            select: USER_SELECT_FIELDS,
                        },
                    },
                });
                if (existing) {
                    list = existing;
                    created = false;
                } else {
                    throw error;
                }
            } else {
                throw error;
            }
        }

        logger.info('POST /api/lists - success', { listId: list.id });

        if (recipeId) {
            void invalidateRecipeInclusionsCache(recipeId, currentUser.id);
        }

        if (created) {
            const isListPrivate = Boolean(list.isPrivate);
            const isListDefault = Boolean(list.isDefault);
            after(async () => {
                await emitServerAnalyticsEvent({
                    category: 'content',
                    name: 'list_created',
                    path: '/lists',
                    locale: currentUser.language || undefined,
                    props: {
                        is_private: isListPrivate,
                        is_default: isListDefault,
                    },
                });
            });
        }

        const safeList = {
            ...list,
            createdAt: list.createdAt.toISOString(),
            updatedAt: list.updatedAt.toISOString(),
            user: list.user
                ? {
                      ...list.user,
                      createdAt: list.user.createdAt.toISOString(),
                      updatedAt: list.user.updatedAt.toISOString(),
                      emailVerified:
                          list.user.emailVerified?.toISOString() || null,
                  }
                : undefined,
            recipes: (list as any).recipes
                ? (list as any).recipes.map((recipe: any) => ({
                      id: recipe.id,
                      title: recipe.title,
                      imageSrc: recipe.imageSrc,
                  }))
                : [],
        };

        return NextResponse.json(safeList);
    } catch (error: any) {
        logger.error('POST /api/lists - error', { error: error.message });
        return internalServerError('Internal Error');
    }
}
