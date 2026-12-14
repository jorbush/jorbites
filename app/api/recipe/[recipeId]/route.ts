import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prismadb';
import { redisCache } from '@/app/lib/redis';
import getCurrentUser from '@/app/actions/getCurrentUser';
import sendNotification from '@/app/actions/sendNotification';
import getRecipeById from '@/app/actions/getRecipeById';
import updateUserLevel from '@/app/actions/updateUserLevel';
import { deleteMultipleFromCloudinary } from '@/app/utils/cloudinary';
import { filterDeletableCloudinaryAssets } from '@/app/utils/mediaSecurity';
import { NotificationType } from '@/app/types/notification';
import {
    unauthorizedResponse,
    invalidInput,
    badRequest,
    forbiddenResponse,
    notFoundResponse,
    internalServerError,
    rateLimitExceeded,
} from '@/app/utils/apiErrors';
import { logger } from '@/app/lib/axiom/server';
import { validateRecipeUpdateData } from '@/app/utils/recipeValidation';
import { SafeRecipe } from '@/app/types';
import {
    authenticatedRatelimit,
    twoFactorRatelimit,
} from '@/app/lib/ratelimit';
import { verifyAndConsumeTwoFactorCode } from '@/app/utils/twoFactorVerification';
import { Prisma } from '@prisma/client';

interface IParams {
    recipeId?: string;
}

export async function POST(
    request: Request,
    props: { params: Promise<IParams> }
) {
    try {
        const [params, body, currentUser] = await Promise.all([
            props.params,
            request.json(),
            getCurrentUser(),
        ]);

        const { operation } = body;

        if (!currentUser) {
            return unauthorizedResponse(
                'User authentication required to interact with recipe'
            );
        }

        if (process.env.ENV === 'production') {
            const { success, reset } = await authenticatedRatelimit.limit(
                currentUser.id
            );
            if (!success) {
                const retryAfterSeconds = Math.max(
                    1,
                    Math.ceil((reset - Date.now()) / 1000)
                );
                logger.warn(
                    'POST /api/recipe/[recipeId] - rate limit exceeded',
                    {
                        userId: currentUser.id,
                    }
                );
                return rateLimitExceeded(
                    `Too many requests. Please try again in ${retryAfterSeconds} seconds.`,
                    retryAfterSeconds
                );
            }
        }

        const { recipeId } = params;

        logger.info('POST /api/recipe/[recipeId] - start', {
            recipeId,
            operation,
            userId: currentUser.id,
        });

        if (!recipeId || typeof recipeId !== 'string') {
            return invalidInput(
                'Recipe ID is required and must be a valid string'
            );
        }

        if (
            !operation ||
            (operation !== 'increment' && operation !== 'decrement')
        ) {
            return badRequest(
                'Operation must be either "increment" or "decrement"'
            );
        }

        const currentRecipe = await prisma.recipe.findUnique({
            where: {
                id: recipeId,
            },
            include: {
                user: {
                    select: {
                        id: true,
                        email: true,
                    },
                },
            },
        });

        if (!currentRecipe) {
            return notFoundResponse('Recipe not found');
        }

        const { user: recipeAuthor, ...safeCurrentRecipe } = currentRecipe;

        let numLikes = currentRecipe.numLikes;
        const favoriteIds = [...(currentUser.favoriteIds || [])];
        const alreadyFavorited = favoriteIds.includes(recipeId);

        if (operation === 'increment') {
            if (!alreadyFavorited) {
                // Add recipe to user's favoriteIds
                favoriteIds.push(recipeId);
                await prisma.user.update({
                    where: {
                        id: currentUser.id,
                    },
                    data: {
                        favoriteIds,
                    },
                });

                // Increment like count
                numLikes++;

                const [, recipe] = await Promise.all([
                    sendNotification({
                        type: NotificationType.NEW_LIKE,
                        userEmail: recipeAuthor.email,
                        params: {
                            userName: currentUser.name,
                            recipeId: recipeId,
                        },
                    }),
                    prisma.recipe.update({
                        where: {
                            id: recipeId,
                        },
                        data: {
                            numLikes,
                        },
                    }),
                    updateUserLevel({
                        userId: recipeAuthor.id,
                    }),
                ]);

                // Invalidate recipe cache so like count is fresh
                try {
                    await redisCache.del(`recipe:${recipeId}`);
                } catch (cacheError: any) {
                    logger.error(
                        'POST /api/recipe/[recipeId] - cache invalidation error',
                        { error: cacheError.message, recipeId }
                    );
                }

                logger.info(
                    'POST /api/recipe/[recipeId] - success (incremented)',
                    {
                        recipeId,
                        operation,
                        numLikes: recipe.numLikes,
                    }
                );
                return NextResponse.json(recipe);
            } else {
                logger.info(
                    'POST /api/recipe/[recipeId] - success (already favorited, no-op)',
                    {
                        recipeId,
                        operation,
                        numLikes: currentRecipe.numLikes,
                    }
                );
                return NextResponse.json(safeCurrentRecipe);
            }
        } else {
            // decrement
            if (alreadyFavorited) {
                // Remove recipe from user's favoriteIds
                const updatedFavoriteIds = favoriteIds.filter(
                    (id) => id !== recipeId
                );
                await prisma.user.update({
                    where: {
                        id: currentUser.id,
                    },
                    data: {
                        favoriteIds: updatedFavoriteIds,
                    },
                });

                // Decrement like count
                if (numLikes > 0) {
                    numLikes--;
                }

                const [recipe] = await Promise.all([
                    prisma.recipe.update({
                        where: {
                            id: recipeId,
                        },
                        data: {
                            numLikes: numLikes,
                        },
                    }),
                    updateUserLevel({
                        userId: recipeAuthor.id,
                    }),
                ]);

                // Invalidate recipe cache so like count is fresh
                try {
                    await redisCache.del(`recipe:${recipeId}`);
                } catch (cacheError: any) {
                    logger.error(
                        'POST /api/recipe/[recipeId] - cache invalidation error',
                        { error: cacheError.message, recipeId }
                    );
                }

                logger.info(
                    'POST /api/recipe/[recipeId] - success (decremented)',
                    {
                        recipeId,
                        operation,
                        numLikes: recipe.numLikes,
                    }
                );
                return NextResponse.json(recipe);
            } else {
                logger.info(
                    'POST /api/recipe/[recipeId] - success (not favorited, no-op)',
                    {
                        recipeId,
                        operation,
                        numLikes: currentRecipe.numLikes,
                    }
                );
                return NextResponse.json(safeCurrentRecipe);
            }
        }
    } catch (error: any) {
        logger.error('POST /api/recipe/[recipeId] - error', {
            error: error.message,
        });
        return internalServerError('Failed to update recipe likes');
    }
}

async function cleanupOldImages(
    recipe: SafeRecipe,
    newImageSrc: string,
    newExtraImages: string[],
    recipeId: string
) {
    const imagesToDelete: string[] = [];
    if (recipe.imageSrc && recipe.imageSrc !== newImageSrc) {
        imagesToDelete.push(recipe.imageSrc);
    }
    const oldExtraImages = recipe.extraImages || [];
    const newExtraImagesSet = new Set(newExtraImages);
    for (const oldImage of oldExtraImages) {
        if (!newExtraImagesSet.has(oldImage)) {
            imagesToDelete.push(oldImage);
        }
    }
    if (imagesToDelete.length > 0) {
        try {
            const safeImagesToDelete = filterDeletableCloudinaryAssets(
                imagesToDelete,
                recipe.userId
            );
            if (safeImagesToDelete.length === 0) {
                return;
            }
            const { successful, failed } =
                await deleteMultipleFromCloudinary(safeImagesToDelete);
            if (successful.length > 0) {
                console.log(
                    `Successfully deleted ${successful.length} old images from Cloudinary for recipe ${recipeId}`
                );
            }
            if (failed.length > 0) {
                console.warn(
                    `Failed to delete ${failed.length} old images from Cloudinary for recipe ${recipeId}:`,
                    failed
                );
            }
        } catch (error) {
            console.error('Error deleting old images from Cloudinary:', error);
        }
    }
}

async function invalidateRecipeCache(
    recipeId: string,
    forkedFromRecipeId?: string | null
) {
    try {
        const deletions = [
            redisCache.del(`recipe:${recipeId}`),
            redisCache.incr('recipes:global:version'),
        ];
        if (forkedFromRecipeId) {
            deletions.push(
                redisCache.del(`recipe:remixes:${forkedFromRecipeId}`)
            );
        }
        await Promise.all(deletions);
    } catch (error: any) {
        logger.error(
            'PATCH /api/recipe/[recipeId] - cache invalidation error',
            {
                error: error.message,
                recipeId,
            }
        );
    }
}

export async function PATCH(
    request: Request,
    props: { params: Promise<IParams> }
) {
    try {
        const [params, currentUser] = await Promise.all([
            props.params,
            getCurrentUser(),
        ]);

        if (!currentUser) {
            return unauthorizedResponse(
                'User authentication required to edit recipe'
            );
        }

        const { recipeId } = params;

        logger.info('PATCH /api/recipe/[recipeId] - start', {
            recipeId,
            userId: currentUser.id,
        });

        if (!recipeId || typeof recipeId !== 'string') {
            return invalidInput(
                'Recipe ID is required and must be a valid string'
            );
        }

        const recipe = await getRecipeById({ recipeId });

        if (!recipe) {
            return notFoundResponse('Recipe not found');
        }

        const isOwner = recipe.userId === currentUser.id;
        const isCoCook =
            Array.isArray(recipe.coCooksIds) &&
            recipe.coCooksIds.includes(currentUser.id);

        if (!isOwner && !isCoCook) {
            return forbiddenResponse(
                'You can only edit your own recipes or recipes you co-cook'
            );
        }

        const body = await request.json();
        const validationErrorResponse = validateRecipeUpdateData(body, recipe);
        if (validationErrorResponse) {
            return validationErrorResponse;
        }

        const {
            title,
            description,
            imageSrc,
            categories,
            method,
            ingredients,
            steps,
            minutes,
            imageSrc1,
            imageSrc2,
            imageSrc3,
            coCooksIds,
            linkedRecipeIds,
            youtubeUrl,
            questId,
            recipeCuisine,
            calories,
            recipeYield,
            prepTime,
            cookTime,
            difficulty,
            protein,
            carbohydrates,
            fat,
            saturatedFat,
            fiber,
            sugar,
            sodium,
            dietaryTags,
            allergens,
            mealTypes,
        } = body;

        // Handle questId - ensure empty strings become null
        let finalQuestId: string | null = null;
        if (questId !== undefined) {
            finalQuestId = questId && questId.trim() !== '' ? questId : null;
        } else if (recipe.questId) {
            finalQuestId = recipe.questId;
        }

        const finalImageSrc =
            imageSrc !== undefined ? imageSrc : recipe.imageSrc;
        const hasExtraImageUpdates =
            imageSrc1 !== undefined ||
            imageSrc2 !== undefined ||
            imageSrc3 !== undefined;
        const finalExtraImages = hasExtraImageUpdates
            ? [imageSrc1, imageSrc2, imageSrc3].filter(Boolean)
            : recipe.extraImages || [];

        await cleanupOldImages(
            recipe,
            finalImageSrc,
            finalExtraImages,
            recipeId
        );

        const updateData: Prisma.RecipeUncheckedUpdateInput = {
            title,
            description,
            imageSrc: imageSrc !== undefined ? imageSrc : undefined,
            method,
            ingredients,
            steps,
            minutes,
            coCooksIds: isOwner ? coCooksIds || [] : recipe.coCooksIds || [],
            linkedRecipeIds:
                linkedRecipeIds !== undefined
                    ? linkedRecipeIds || []
                    : recipe.linkedRecipeIds || [],
            youtubeUrl: youtubeUrl?.trim() || null,
            questId: finalQuestId,
            ...(categories !== undefined && { categories }),
            ...(hasExtraImageUpdates && { extraImages: finalExtraImages }),
        };

        if (recipeCuisine !== undefined) {
            updateData.recipeCuisine = recipeCuisine || null;
        }
        if (calories !== undefined) {
            updateData.calories =
                calories !== null && calories !== ''
                    ? parseInt(calories.toString(), 10)
                    : null;
        }
        if (recipeYield !== undefined) {
            updateData.recipeYield =
                recipeYield !== null && recipeYield !== ''
                    ? parseInt(recipeYield.toString(), 10)
                    : null;
        }
        if (prepTime !== undefined) {
            updateData.prepTime =
                prepTime !== null && prepTime !== ''
                    ? parseInt(prepTime.toString(), 10)
                    : null;
        }
        if (cookTime !== undefined) {
            updateData.cookTime =
                cookTime !== null && cookTime !== ''
                    ? parseInt(cookTime.toString(), 10)
                    : null;
        }
        if (difficulty !== undefined) {
            updateData.difficulty = difficulty || null;
        }
        if (protein !== undefined) {
            updateData.protein =
                protein !== null && protein !== ''
                    ? parseInt(protein.toString(), 10)
                    : null;
        }
        if (carbohydrates !== undefined) {
            updateData.carbohydrates =
                carbohydrates !== null && carbohydrates !== ''
                    ? parseInt(carbohydrates.toString(), 10)
                    : null;
        }
        if (fat !== undefined) {
            updateData.fat =
                fat !== null && fat !== ''
                    ? parseInt(fat.toString(), 10)
                    : null;
        }
        if (saturatedFat !== undefined) {
            updateData.saturatedFat =
                saturatedFat !== null && saturatedFat !== ''
                    ? parseInt(saturatedFat.toString(), 10)
                    : null;
        }
        if (fiber !== undefined) {
            updateData.fiber =
                fiber !== null && fiber !== ''
                    ? parseInt(fiber.toString(), 10)
                    : null;
        }
        if (sugar !== undefined) {
            updateData.sugar =
                sugar !== null && sugar !== ''
                    ? parseInt(sugar.toString(), 10)
                    : null;
        }
        if (sodium !== undefined) {
            updateData.sodium =
                sodium !== null && sodium !== ''
                    ? parseInt(sodium.toString(), 10)
                    : null;
        }
        if (dietaryTags !== undefined) {
            updateData.dietaryTags = Array.isArray(dietaryTags)
                ? Array.from(new Set(dietaryTags))
                : [];
        }
        if (allergens !== undefined) {
            updateData.allergens = Array.isArray(allergens)
                ? Array.from(new Set(allergens))
                : [];
        }
        if (mealTypes !== undefined) {
            updateData.mealTypes = Array.isArray(mealTypes)
                ? Array.from(new Set(mealTypes))
                : [];
        }

        const updatedRecipe = await prisma.recipe.update({
            where: {
                id: recipeId,
            },
            data: updateData,
        });

        logger.info('PATCH /api/recipe/[recipeId] - success', { recipeId });

        await invalidateRecipeCache(recipeId, recipe.forkedFromRecipeId);

        return NextResponse.json(updatedRecipe);
    } catch (error: any) {
        logger.error('PATCH /api/recipe/[recipeId] - error', {
            error: error.message,
        });
        return internalServerError('Failed to update recipe');
    }
}

export async function DELETE(
    request: Request,
    props: { params: Promise<IParams> }
) {
    try {
        const [params, currentUser] = await Promise.all([
            props.params,
            getCurrentUser(),
        ]);

        if (!currentUser) {
            return unauthorizedResponse(
                'User authentication required to delete recipe'
            );
        }

        const { recipeId } = params;

        logger.info('DELETE /api/recipe/[recipeId] - start', {
            recipeId,
            userId: currentUser.id,
        });

        if (!recipeId || typeof recipeId !== 'string') {
            return invalidInput(
                'Recipe ID is required and must be a valid string'
            );
        }

        const recipe = await getRecipeById({ recipeId });

        if (!recipe) {
            return notFoundResponse('Recipe not found');
        }

        if (recipe.userId !== currentUser.id) {
            return forbiddenResponse('You can only delete your own recipes');
        }

        if (currentUser.twoFactorEnabled) {
            if (
                process.env.NODE_ENV === 'production' ||
                process.env.ENV === 'production'
            ) {
                const { success, reset } = await twoFactorRatelimit.limit(
                    `delete_recipe:${currentUser.id}`
                );
                if (!success) {
                    const retryAfterSeconds = Math.max(
                        1,
                        Math.ceil((reset - Date.now()) / 1000)
                    );
                    return rateLimitExceeded(
                        'Too many 2FA verification attempts. Please try again later.',
                        retryAfterSeconds
                    );
                }
            }

            const twoFactorUser = await prisma.user.findUnique({
                where: {
                    id: currentUser.id,
                },
                select: {
                    id: true,
                    twoFactorEnabled: true,
                    twoFactorSecret: true,
                    twoFactorBackupCodes: true,
                    twoFactorLastUsedStep: true,
                },
            });

            if (
                twoFactorUser?.twoFactorEnabled &&
                twoFactorUser.twoFactorSecret
            ) {
                const body =
                    typeof request.json === 'function'
                        ? await request.json().catch(() => ({}))
                        : {};
                const twoFactorCode = (body as { twoFactorCode?: unknown })
                    ?.twoFactorCode;

                if (
                    !twoFactorCode ||
                    typeof twoFactorCode !== 'string' ||
                    !twoFactorCode.trim()
                ) {
                    return badRequest(
                        'Two-factor authentication code is required to delete your recipe'
                    );
                }

                const verification = await verifyAndConsumeTwoFactorCode({
                    user: twoFactorUser,
                    code: twoFactorCode,
                });

                if (!verification.valid) {
                    return badRequest('Invalid two-factor authentication code');
                }
            }
        }

        const imageUrls: string[] = [];
        if (recipe.imageSrc) {
            imageUrls.push(recipe.imageSrc);
        }
        if (recipe.extraImages && recipe.extraImages.length > 0) {
            imageUrls.push(...recipe.extraImages);
        }
        if (imageUrls.length > 0) {
            try {
                const safeImageUrls = filterDeletableCloudinaryAssets(
                    imageUrls,
                    recipe.userId
                );
                if (safeImageUrls.length > 0) {
                    const { successful, failed } =
                        await deleteMultipleFromCloudinary(safeImageUrls);
                    if (successful.length > 0) {
                        console.log(
                            `Successfully deleted ${successful.length} images from Cloudinary for recipe ${recipeId}`
                        );
                    }
                    if (failed.length > 0) {
                        console.warn(
                            `Failed to delete ${failed.length} images from Cloudinary for recipe ${recipeId}:`,
                            failed
                        );
                    }
                }
            } catch (error) {
                console.error('Error deleting images from Cloudinary:', error);
            }
        }

        const [deletedRecipe] = await Promise.all([
            prisma.recipe.delete({
                where: {
                    id: recipeId,
                },
            }),
            updateUserLevel({
                userId: recipe.userId,
            }),
        ]);

        if (recipe.forkedFromRecipeId) {
            try {
                const parentRecipe = await prisma.recipe.findUnique({
                    where: { id: recipe.forkedFromRecipeId },
                    select: { userId: true },
                });
                if (parentRecipe && parentRecipe.userId !== currentUser.id) {
                    await updateUserLevel({
                        userId: parentRecipe.userId,
                    }).catch((err: unknown) =>
                        logger.warn(
                            'DELETE /api/recipe/[recipeId] - parent author level update error',
                            {
                                error:
                                    err instanceof Error
                                        ? err.message
                                        : String(err),
                                parentAuthorId: parentRecipe.userId,
                                recipeId,
                            }
                        )
                    );
                }
            } catch (err: unknown) {
                logger.warn(
                    'DELETE /api/recipe/[recipeId] - parent recipe lookup error',
                    {
                        error: err instanceof Error ? err.message : String(err),
                        recipeId,
                    }
                );
            }
        }

        logger.info('DELETE /api/recipe/[recipeId] - success', {
            recipeId,
        });

        // Invalidate cache
        try {
            const cacheInvalidations = [
                redisCache.del(`recipe:${recipeId}`),
                redisCache.del(`recipe:comments:${recipeId}`),
                redisCache.del(`recipe:cooksnaps:${recipeId}`),
                redisCache.del(`recipe:remixes:${recipeId}`),
                redisCache.del(`recipe:inclusions:public:${recipeId}`),
                redisCache.del(
                    `recipe:inclusions:user:${recipeId}:${currentUser.id}`
                ),
                redisCache.del(`recipes:graph:${currentUser.id}`),
                redisCache.del(`user:activity:graph:${currentUser.id}`),
                redisCache.incr('recipes:global:version'),
            ];
            if (recipe.forkedFromRecipeId) {
                cacheInvalidations.push(
                    redisCache.del(
                        `recipe:remixes:${recipe.forkedFromRecipeId}`
                    )
                );
            }
            await Promise.all(cacheInvalidations);
        } catch (error: any) {
            logger.error(
                'DELETE /api/recipe/[recipeId] - cache invalidation error',
                {
                    error: error.message,
                    recipeId,
                }
            );
        }

        return NextResponse.json(deletedRecipe);
    } catch (error: any) {
        logger.error('DELETE /api/recipe/[recipeId] - error', {
            error: error.message,
        });
        return internalServerError('Failed to delete recipe');
    }
}
