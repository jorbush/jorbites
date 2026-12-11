import { expect } from '@jest/globals';

jest.mock('@/app/lib/analytics/server', () => ({
    emitServerAnalyticsEvent: jest.fn().mockResolvedValue(true),
}));

jest.mock('@/app/lib/ratelimit', () => ({
    authenticatedRatelimit: {
        limit: jest.fn().mockResolvedValue({ success: true, reset: 0 }),
    },
    contentCreationRatelimit: {
        limit: jest.fn().mockResolvedValue({ success: true, reset: 0 }),
    },
}));

jest.mock('@/app/actions/getCurrentUser', () => jest.fn());
jest.mock('@/app/actions/sendNotification', () =>
    jest.fn().mockResolvedValue(null)
);
jest.mock('@/app/actions/updateUserLevel', () =>
    jest.fn().mockResolvedValue(null)
);
jest.mock('@/app/utils/recipeRating', () => ({
    recomputeRecipeRating: jest.fn().mockResolvedValue({
        averageRating: 5,
        ratingCount: 1,
    }),
}));
jest.mock('@/app/lib/recipeInclusionsCache', () => ({
    invalidateRecipeInclusionsCache: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/app/services/draftService', () => ({
    DraftService: {
        joinSharedDraft: jest.fn(),
        cleanUpDraftOnPublish: jest.fn().mockResolvedValue(undefined),
    },
}));
jest.mock('@/app/services/questService', () => ({
    completeQuest: jest.fn(),
}));
jest.mock('@/app/lib/prismadb', () => ({
    recipe: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
    },
    quest: {
        create: jest.fn(),
    },
    workshop: {
        findUnique: jest.fn(),
    },
    workshopParticipant: {
        findUnique: jest.fn(),
        create: jest.fn(),
        delete: jest.fn(),
    },
    planning: {
        create: jest.fn(),
    },
    list: {
        create: jest.fn(),
        findFirst: jest.fn(),
    },
}));

import { emitServerAnalyticsEvent } from '@/app/lib/analytics/server';
import getCurrentUser from '@/app/actions/getCurrentUser';
import prisma from '@/app/lib/prismadb';
import { DraftService } from '@/app/services/draftService';
import { completeQuest } from '@/app/services/questService';
import { getCourseQuestions } from '@/app/utils/courseQuestions';

import { POST as RecipesPOST } from '@/app/api/recipes/route';
import { GET as DraftJoinGET } from '@/app/api/draft/join/route';
import { POST as VerifyTestPOST } from '@/app/api/courses/verify-test/route';
import { POST as CommentsPOST } from '@/app/api/comments/route';
import { POST as QuestsPOST } from '@/app/api/quests/route';
import { POST as QuestCompletePOST } from '@/app/api/quests/[id]/complete/route';
import { POST as WorkshopJoinPOST } from '@/app/api/workshop/[workshopId]/join/route';
import { POST as PlanningsPOST } from '@/app/api/plannings/route';
import { POST as ListsPOST } from '@/app/api/lists/route';

const mockUser = {
    id: '507f1f77bcf86cd799439011',
    name: 'Chef Test',
    email: 'chef@example.com',
    language: 'es',
    createdAt: new Date(),
    updatedAt: new Date(),
    emailVerified: null,
};

describe('Server-side analytics event wiring (#1884)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        delete process.env.ENV;
        jest.mocked(getCurrentUser).mockResolvedValue(mockUser as any);
    });

    it('emits recipe_create_step (published) on POST /api/recipes', async () => {
        (prisma.recipe.findFirst as jest.Mock).mockResolvedValue(null);
        (prisma.recipe.create as jest.Mock).mockResolvedValue({
            id: 'recipe-1',
            title: 'Tortilla',
            coCooksIds: [],
            linkedRecipeIds: [],
            questId: null,
            userId: mockUser.id,
        });

        const req = new Request('http://localhost/api/recipes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Tortilla',
                description: 'Classic Spanish omelette',
                imageSrc: 'https://cdn.jorbites.com/img.jpg',
                categories: ['Dinner'],
                method: 'Pan',
                ingredients: ['3 eggs', '2 potatoes'],
                steps: ['Peel potatoes', 'Cook omelette'],
                minutes: 25,
            }),
        });

        const res = await RecipesPOST(req);
        expect(res.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                category: 'funnel',
                name: 'recipe_create_step',
                path: '/recipes',
                locale: 'es',
                props: { step: 'published', is_fork: false },
            })
        );
    });

    it('emits collab_draft_step (joined) on GET /api/draft/join', async () => {
        (DraftService.joinSharedDraft as jest.Mock).mockResolvedValue({
            success: true,
        });

        const req = new Request(
            'http://localhost/api/draft/join?draft=draft-1&token=tok-1'
        );
        const res = await DraftJoinGET(req);
        expect(res.status).toBe(307);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'funnel',
            name: 'collab_draft_step',
            path: '/api/draft/join',
            locale: 'es',
            props: { step: 'joined' },
        });
    });

    it('emits course_step (test_passed) only when POST /api/courses/verify-test passes', async () => {
        process.env.NEXTAUTH_SECRET = 'test-secret-for-course-signing';
        const questions = getCourseQuestions('jorbites-basics')!;
        const correctAnswers = Object.fromEntries(
            questions.map((q) => [q.id, q.correctIndex])
        );

        const passReq = new Request(
            'http://localhost/api/courses/verify-test',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    courseId: 'jorbites-basics',
                    answers: correctAnswers,
                }),
            }
        );
        const passRes = await VerifyTestPOST(passReq);
        expect(passRes.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'funnel',
            name: 'course_step',
            path: '/courses/jorbites-basics',
            locale: 'es',
            props: { step: 'test_passed', course_id: 'jorbites-basics' },
        });

        jest.clearAllMocks();
        jest.mocked(getCurrentUser).mockResolvedValue(mockUser as any);
        const wrongAnswers = Object.fromEntries(
            questions.map((q) => [
                q.id,
                (q.correctIndex + 1) % q.options.en.length,
            ])
        );
        const failReq = new Request(
            'http://localhost/api/courses/verify-test',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    courseId: 'jorbites-basics',
                    answers: wrongAnswers,
                }),
            }
        );
        const failRes = await VerifyTestPOST(failReq);
        expect(failRes.status).toBe(200);
        expect(emitServerAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('emits comment_created on POST /api/comments', async () => {
        (prisma.recipe.findUnique as jest.Mock).mockResolvedValue({
            id: 'recipe-1',
            title: 'Pasta',
            userId: 'other-user',
            user: { id: 'other-user', email: 'other@example.com' },
        });
        (prisma.recipe.update as jest.Mock).mockResolvedValue({
            id: 'recipe-1',
            comments: [{ id: 'comment-1' }],
        });

        const req = new Request('http://localhost/api/comments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                recipeId: 'recipe-1',
                comment: 'Delicious!',
                rating: 5,
            }),
        });

        const res = await CommentsPOST(req);
        expect(res.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'content',
            name: 'comment_created',
            path: '/recipes/[id]',
            locale: 'es',
            props: { has_rating: true, has_image: false },
        });
    });

    it('emits quest_created on POST /api/quests', async () => {
        (prisma.quest.create as jest.Mock).mockResolvedValue({
            id: 'quest-1',
            title: 'Best Gazpacho',
            description: 'Looking for a chilled tomato soup',
            userId: mockUser.id,
            status: 'open',
        });

        const req = new Request('http://localhost/api/quests', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Best Gazpacho',
                description: 'Looking for a chilled tomato soup',
            }),
        });

        const res = await QuestsPOST(req);
        expect(res.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'content',
            name: 'quest_created',
            path: '/quests',
            locale: 'es',
        });
    });

    it('emits quest_completed on POST /api/quests/[id]/complete', async () => {
        (completeQuest as jest.Mock).mockResolvedValue({
            quest: { id: 'quest-1', status: 'completed' },
        });

        const req = new Request(
            'http://localhost/api/quests/quest-1/complete',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipeId: 'recipe-99' }),
            }
        );

        const res = await QuestCompletePOST(req, {
            params: Promise.resolve({ id: 'quest-1' }),
        });
        expect(res.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'content',
            name: 'quest_completed',
            path: '/quests/[id]',
            locale: 'es',
            props: { has_recipe: true },
        });
    });

    it('emits workshop_joined on join action only (not leave) in POST /api/workshop/[workshopId]/join', async () => {
        const futureDate = new Date(Date.now() + 86400000);
        (prisma.workshop.findUnique as jest.Mock).mockResolvedValue({
            id: 'workshop-1',
            isPrivate: false,
            whitelistedUserIds: [],
            hostId: 'host-1',
            date: futureDate,
            participants: [],
        });
        (prisma.workshopParticipant.findUnique as jest.Mock).mockResolvedValue(
            null
        );
        (prisma.workshopParticipant.create as jest.Mock).mockResolvedValue({});

        const joinReq = new Request(
            'http://localhost/api/workshop/workshop-1/join',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'join' }),
            }
        );

        const joinRes = await WorkshopJoinPOST(joinReq, {
            params: Promise.resolve({ workshopId: 'workshop-1' }),
        });
        expect(joinRes.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'content',
            name: 'workshop_joined',
            path: '/workshops/[id]',
            locale: 'es',
            props: { is_private: false },
        });

        jest.clearAllMocks();
        jest.mocked(getCurrentUser).mockResolvedValue(mockUser as any);
        (prisma.workshop.findUnique as jest.Mock).mockResolvedValue({
            id: 'workshop-1',
            isPrivate: false,
            whitelistedUserIds: [],
            hostId: 'host-1',
            date: futureDate,
            participants: [{ userId: mockUser.id }],
        });
        (prisma.workshopParticipant.findUnique as jest.Mock).mockResolvedValue({
            workshopId: 'workshop-1',
            userId: mockUser.id,
        });
        (prisma.workshopParticipant.delete as jest.Mock).mockResolvedValue({});

        const leaveReq = new Request(
            'http://localhost/api/workshop/workshop-1/join',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'leave' }),
            }
        );
        const leaveRes = await WorkshopJoinPOST(leaveReq, {
            params: Promise.resolve({ workshopId: 'workshop-1' }),
        });
        expect(leaveRes.status).toBe(200);
        expect(emitServerAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('emits planning_created on POST /api/plannings', async () => {
        const now = new Date();
        (prisma.planning.create as jest.Mock).mockResolvedValue({
            id: 'plan-1',
            name: 'Weekly Menu',
            description: null,
            isPrivate: true,
            userId: mockUser.id,
            createdAt: now,
            updatedAt: now,
            user: mockUser,
        });

        const req = new Request('http://localhost/api/plannings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Weekly Menu', isPrivate: true }),
        });

        const res = await PlanningsPOST(req);
        expect(res.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'content',
            name: 'planning_created',
            path: '/plannings',
            locale: 'es',
            props: { is_private: true },
        });
    });

    it('emits list_created on POST /api/lists when creating a new list, and skips when returning existing default', async () => {
        const now = new Date();
        (prisma.list.create as jest.Mock).mockResolvedValue({
            id: 'list-1',
            name: 'Favorites',
            isPrivate: false,
            isDefault: false,
            userId: mockUser.id,
            createdAt: now,
            updatedAt: now,
            user: mockUser,
        });

        const req = new Request('http://localhost/api/lists', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Favorites', isPrivate: false }),
        });

        const res = await ListsPOST(req);
        expect(res.status).toBe(200);
        expect(emitServerAnalyticsEvent).toHaveBeenCalledWith({
            category: 'content',
            name: 'list_created',
            path: '/lists',
            locale: 'es',
            props: { is_private: false, is_default: false },
        });

        jest.clearAllMocks();
        jest.mocked(getCurrentUser).mockResolvedValue(mockUser as any);
        (prisma.list.create as jest.Mock).mockRejectedValue(
            new Error('Unique constraint')
        );
        (prisma.list.findFirst as jest.Mock).mockResolvedValue({
            id: 'list-default',
            name: 'Saved',
            isPrivate: true,
            isDefault: true,
            userId: mockUser.id,
            createdAt: now,
            updatedAt: now,
            user: mockUser,
        });

        const dupReq = new Request('http://localhost/api/lists', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Saved', isDefault: true }),
        });

        const dupRes = await ListsPOST(dupReq);
        expect(dupRes.status).toBe(200);
        expect(emitServerAnalyticsEvent).not.toHaveBeenCalled();
    });
});
