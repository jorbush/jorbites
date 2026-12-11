import { NextResponse, after } from 'next/server';
import { emitServerAnalyticsEvent } from '@/app/lib/analytics/server';
import prisma from '@/app/lib/prismadb';
import getCurrentUser from '@/app/actions/getCurrentUser';
import {
    unauthorizedResponse,
    invalidInput,
    badRequest,
    forbiddenResponse,
    notFoundResponse,
    internalServerError,
    rateLimitExceeded,
} from '@/app/utils/apiErrors';
import { WORKSHOP_MAX_PARTICIPANTS } from '@/app/utils/constants';
import { logger } from '@/app/lib/axiom/server';
import { authenticatedRatelimit } from '@/app/lib/ratelimit';

interface IParams {
    workshopId?: string;
}

export async function POST(
    request: Request,
    props: { params: Promise<IParams> }
) {
    try {
        const params = await props.params;
        const currentUser = await getCurrentUser();

        if (!currentUser) {
            return unauthorizedResponse(
                'User authentication required to join workshop'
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
                    'POST /api/workshop/[workshopId]/join - rate limit exceeded',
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

        const { workshopId } = params;
        const body = await request.json();
        const { action } = body; // 'join' or 'leave'

        logger.info('POST /api/workshop/[workshopId]/join - start', {
            workshopId,
            action,
            userId: currentUser.id,
        });

        if (!workshopId || typeof workshopId !== 'string') {
            return invalidInput(
                'Workshop ID is required and must be a valid string'
            );
        }

        if (!action || (action !== 'join' && action !== 'leave')) {
            return badRequest('Action must be either "join" or "leave"');
        }

        const workshop = await prisma.workshop.findUnique({
            where: { id: workshopId },
            include: {
                host: true,
                participants: true,
            },
        });

        if (!workshop) {
            return notFoundResponse('Workshop not found');
        }

        // Check if workshop is private and user is not whitelisted
        if (
            workshop.isPrivate &&
            !workshop.whitelistedUserIds.includes(currentUser.id) &&
            workshop.hostId !== currentUser.id
        ) {
            return forbiddenResponse(
                'This is a private workshop and you are not invited'
            );
        }

        // Check if workshop date has passed
        if (workshop.date < new Date()) {
            return badRequest('Cannot join a workshop that has already passed');
        }

        if (action === 'join') {
            // Check if already joined
            const existingParticipant =
                await prisma.workshopParticipant.findUnique({
                    where: {
                        workshopId_userId: {
                            workshopId: workshopId,
                            userId: currentUser.id,
                        },
                    },
                });

            if (existingParticipant) {
                return badRequest('You have already joined this workshop');
            }

            // Check participant limit
            if (workshop.participants.length >= WORKSHOP_MAX_PARTICIPANTS) {
                return badRequest('Workshop has reached maximum capacity');
            }

            // Create participant
            await prisma.workshopParticipant.create({
                data: {
                    workshopId: workshopId,
                    userId: currentUser.id,
                },
            });

            // Notify host if notifications enabled
            // if (workshop.host.emailNotifications) {
            //     await sendNotification({
            //         type: NotificationType.NEW_LIKE, // TODO: Create WORKSHOP_JOIN type
            //         userEmail: workshop.host.email,
            //         params: {
            //             userName: currentUser.name,
            //             recipeId: workshopId,
            //         },
            //     });
            // }

            logger.info('POST /api/workshop/[workshopId]/join - joined', {
                workshopId,
                userId: currentUser.id,
            });

            after(async () => {
                await emitServerAnalyticsEvent({
                    category: 'content',
                    name: 'workshop_joined',
                    path: '/workshops/[id]',
                    locale: currentUser.language || undefined,
                    props: {
                        is_private: Boolean(workshop.isPrivate),
                    },
                });
            });

            return NextResponse.json({
                message: 'Successfully joined workshop',
            });
        } else {
            // Leave workshop
            const participant = await prisma.workshopParticipant.findUnique({
                where: {
                    workshopId_userId: {
                        workshopId: workshopId,
                        userId: currentUser.id,
                    },
                },
            });

            if (!participant) {
                return badRequest('You are not a participant of this workshop');
            }

            await prisma.workshopParticipant.delete({
                where: {
                    workshopId_userId: {
                        workshopId: workshopId,
                        userId: currentUser.id,
                    },
                },
            });

            logger.info('POST /api/workshop/[workshopId]/join - left', {
                workshopId,
                userId: currentUser.id,
            });
            return NextResponse.json({ message: 'Successfully left workshop' });
        }
    } catch (error: any) {
        logger.error('POST /api/workshop/[workshopId]/join - error', {
            error: error.message,
        });
        return internalServerError('Failed to process workshop participation');
    }
}
