import { expect } from '@jest/globals';
import { DELETE as RecipeDELETE } from '@/app/api/recipe/[recipeId]/route';
import getCurrentUser from '@/app/actions/getCurrentUser';
import getRecipeById from '@/app/actions/getRecipeById';
import updateUserLevel from '@/app/actions/updateUserLevel';
import prisma from '@/app/lib/prismadb';
import { deleteMultipleFromCloudinary } from '@/app/utils/cloudinary';
import { twoFactorRatelimit } from '@/app/lib/ratelimit';
import {
    generateTotpSecret,
    generateTotpCode,
    encryptTotpSecret,
    generateBackupCodes,
} from '@/app/utils/totp';

jest.mock('@/app/actions/getCurrentUser', () => ({
    __esModule: true,
    default: jest.fn(),
}));

jest.mock('@/app/actions/getRecipeById', () => ({
    __esModule: true,
    default: jest.fn(),
}));

jest.mock('@/app/actions/updateUserLevel', () => ({
    __esModule: true,
    default: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/app/utils/cloudinary', () => ({
    deleteMultipleFromCloudinary: jest
        .fn()
        .mockResolvedValue({ successful: [], failed: [] }),
}));

jest.mock('@/app/lib/ratelimit', () => ({
    authenticatedRatelimit: {
        limit: jest
            .fn()
            .mockResolvedValue({ success: true, reset: Date.now() + 1000 }),
    },
    twoFactorRatelimit: {
        limit: jest
            .fn()
            .mockResolvedValue({ success: true, reset: Date.now() + 1000 }),
    },
}));

jest.mock('@/app/lib/prismadb', () => ({
    __esModule: true,
    default: {
        user: {
            findUnique: jest.fn(),
            updateMany: jest.fn(),
        },
        recipe: {
            delete: jest.fn(),
            findUnique: jest.fn(),
        },
    },
}));

describe('DELETE /api/recipe/[recipeId] - 2FA Step-Up Verification', () => {
    const params = Promise.resolve({ recipeId: 'recipe-1' });
    const mockRecipe = {
        id: 'recipe-1',
        userId: 'user-1',
        title: 'Avocado Toast',
        imageSrc:
            'https://res.cloudinary.com/demo/image/upload/v1/users/user-1/toast.webp',
        extraImages: [],
    };

    beforeEach(() => {
        jest.clearAllMocks();
        delete process.env.ENV;
        jest.mocked(getRecipeById).mockResolvedValue(mockRecipe as any);
        jest.mocked(prisma.recipe.delete).mockResolvedValue(mockRecipe as any);
    });

    it('returns 400 when 2FA is enabled and twoFactorCode is missing, without deleting media or recipe', async () => {
        const secret = generateTotpSecret();
        jest.mocked(getCurrentUser).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
        } as any);
        jest.mocked(prisma.user.findUnique).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
            twoFactorSecret: encryptTotpSecret(secret),
            twoFactorBackupCodes: [],
            twoFactorLastUsedStep: null,
        } as any);

        const req = new Request('http://localhost/api/recipe/recipe-1', {
            method: 'DELETE',
        });

        const res = await RecipeDELETE(req, { params });
        const data = await res.json();

        expect(res.status).toBe(400);
        expect(data.error).toContain('Two-factor authentication code');
        expect(deleteMultipleFromCloudinary).not.toHaveBeenCalled();
        expect(prisma.recipe.delete).not.toHaveBeenCalled();
    });

    it('rejects replayed TOTP code on recipe deletion', async () => {
        const secret = generateTotpSecret();
        const code = generateTotpCode(secret);
        const currentStep = Math.floor(Date.now() / 1000 / 30);

        jest.mocked(getCurrentUser).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
        } as any);
        jest.mocked(prisma.user.findUnique).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
            twoFactorSecret: encryptTotpSecret(secret),
            twoFactorBackupCodes: [],
            twoFactorLastUsedStep: currentStep,
        } as any);

        const req = new Request('http://localhost/api/recipe/recipe-1', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ twoFactorCode: code }),
        });

        const res = await RecipeDELETE(req, { params });
        const data = await res.json();

        expect(res.status).toBe(400);
        expect(data.error).toBe('Invalid two-factor authentication code');
        expect(deleteMultipleFromCloudinary).not.toHaveBeenCalled();
        expect(prisma.recipe.delete).not.toHaveBeenCalled();
    });

    it('deletes recipe when 2FA is enabled and a valid fresh TOTP code is provided', async () => {
        const secret = generateTotpSecret();
        const code = generateTotpCode(secret);

        jest.mocked(getCurrentUser).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
        } as any);
        jest.mocked(prisma.user.findUnique).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
            twoFactorSecret: encryptTotpSecret(secret),
            twoFactorBackupCodes: [],
            twoFactorLastUsedStep: null,
        } as any);
        jest.mocked(prisma.user.updateMany).mockResolvedValueOnce({ count: 1 });

        const req = new Request('http://localhost/api/recipe/recipe-1', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ twoFactorCode: code }),
        });

        const res = await RecipeDELETE(req, { params });

        expect(res.status).toBe(200);
        expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.recipe.delete).toHaveBeenCalledWith({
            where: { id: 'recipe-1' },
        });
        expect(updateUserLevel).toHaveBeenCalledWith({ userId: 'user-1' });
    });

    it('deletes recipe when 2FA is enabled and a valid one-time backup code is provided', async () => {
        const secret = generateTotpSecret();
        const { rawCodes, hashedCodes } = generateBackupCodes(4);

        jest.mocked(getCurrentUser).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
        } as any);
        jest.mocked(prisma.user.findUnique).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
            twoFactorSecret: encryptTotpSecret(secret),
            twoFactorBackupCodes: hashedCodes,
            twoFactorLastUsedStep: null,
        } as any);
        jest.mocked(prisma.user.updateMany).mockResolvedValueOnce({ count: 1 });

        const req = new Request('http://localhost/api/recipe/recipe-1', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ twoFactorCode: rawCodes[0] }),
        });

        const res = await RecipeDELETE(req, { params });

        expect(res.status).toBe(200);
        expect(prisma.recipe.delete).toHaveBeenCalledWith({
            where: { id: 'recipe-1' },
        });
    });

    it('allows deleting recipe without twoFactorCode when 2FA is not enabled', async () => {
        jest.mocked(getCurrentUser).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: false,
        } as any);

        const req = new Request('http://localhost/api/recipe/recipe-1', {
            method: 'DELETE',
        });

        const res = await RecipeDELETE(req, { params });

        expect(res.status).toBe(200);
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
        expect(prisma.recipe.delete).toHaveBeenCalledWith({
            where: { id: 'recipe-1' },
        });
    });

    it('enforces twoFactorRatelimit in production when 2FA is enabled', async () => {
        process.env.ENV = 'production';
        jest.mocked(getCurrentUser).mockResolvedValueOnce({
            id: 'user-1',
            twoFactorEnabled: true,
        } as any);
        jest.mocked(twoFactorRatelimit.limit).mockResolvedValueOnce({
            success: false,
            reset: Date.now() + 5000,
        } as any);

        const req = new Request('http://localhost/api/recipe/recipe-1', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ twoFactorCode: '123456' }),
        });

        const res = await RecipeDELETE(req, { params });

        expect(res.status).toBe(429);
        expect(twoFactorRatelimit.limit).toHaveBeenCalledWith(
            'delete_recipe:user-1'
        );
        expect(prisma.recipe.delete).not.toHaveBeenCalled();
    });
});
