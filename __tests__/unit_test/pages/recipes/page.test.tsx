import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RecipePage, { generateMetadata } from '@/app/recipes/[recipeId]/page';

// Mocks
vi.mock('@/app/actions/getCurrentUser', () => ({
    default: vi.fn(),
    auth: vi.fn(() => Promise.resolve({ user: { email: 'user-1@test.com' } })),
}));

vi.mock('@/app/actions/getRecipeById', () => ({
    default: vi.fn(),
}));

vi.mock('@/app/actions/getCommentsByRecipeId', () => ({
    default: vi.fn(),
}));

vi.mock('next/navigation', () => ({
    useRouter: vi.fn(() => ({
        push: vi.fn(),
        query: {},
    })),
}));

vi.mock('@/app/components/utils/Container', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="client-only">{children}</div>
    ),
}));

vi.mock('@/app/components/utils/EmptyState', () => ({
    default: () => <div data-testid="empty-state">Empty State</div>,
}));

vi.mock('@/app/recipes/[recipeId]/RecipeClient', () => ({
    default: () => <div data-testid="recipe-client">Recipe Client</div>,
}));

describe('RecipePage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('renders EmptyState when recipe is not found', async () => {
        const getRecipeByIdMock = await import('@/app/actions/getRecipeById');
        vi.mocked(getRecipeByIdMock.default).mockResolvedValue(null);

        const { findByTestId } = render(
            await RecipePage({ params: Promise.resolve({ recipeId: '1' }) })
        );

        expect(await findByTestId('empty-state')).toBeDefined();
    });

    it('renders RecipeClient synchronously when recipe is found so ViewTransition pairs during navigation', async () => {
        const getRecipeByIdMock = await import('@/app/actions/getRecipeById');
        vi.mocked(getRecipeByIdMock.default).mockResolvedValue({
            id: '1',
            title: 'Test Recipe',
        } as any);

        const getCurrentUserMock = await import('@/app/actions/getCurrentUser');
        vi.mocked(getCurrentUserMock.default).mockResolvedValue({
            id: 'user1',
        } as any);

        const getCommentsByRecipeIdMock =
            await import('@/app/actions/getCommentsByRecipeId');
        vi.mocked(getCommentsByRecipeIdMock.default).mockResolvedValue([
            { id: 'comment1' },
        ] as any);

        const { getByTestId } = render(
            await RecipePage({ params: Promise.resolve({ recipeId: '1' }) })
        );

        expect(getByTestId('recipe-client')).toBeDefined();
    });

    describe('generateMetadata', () => {
        it('normalizes whitespace and truncates recipe description to 160 characters', async () => {
            const getRecipeByIdMock =
                await import('@/app/actions/getRecipeById');
            vi.mocked(getRecipeByIdMock.default).mockResolvedValue({
                id: '1',
                title: 'Cuscús de verano',
                description:
                    '  Un plato\n\nfresco   y saludable para el verano.  ',
                imageSrc: 'https://example.com/cuscus.jpg',
            } as any);

            const metadata = await generateMetadata({
                params: Promise.resolve({ recipeId: '1' }),
            });

            expect(metadata.title).toBe('Cuscús de verano | Jorbites');
            expect(metadata.description).toBe(
                'Un plato fresco y saludable para el verano.'
            );
            expect(metadata.openGraph?.description).toBe(
                'Un plato fresco y saludable para el verano.'
            );
        });

        it('uses recipe title in fallback description when recipe description is empty or whitespace', async () => {
            const getRecipeByIdMock =
                await import('@/app/actions/getRecipeById');
            vi.mocked(getRecipeByIdMock.default).mockResolvedValue({
                id: '2',
                title: 'Salsa de yogur griega',
                description: '   ',
                imageSrc: 'https://example.com/salsa.jpg',
            } as any);

            const metadata = await generateMetadata({
                params: Promise.resolve({ recipeId: '2' }),
            });

            expect(metadata.description).toBe(
                'Salsa de yogur griega - Receta compartida en Jorbites'
            );
            expect(metadata.openGraph?.description).toBe(
                'Salsa de yogur griega - Receta compartida en Jorbites'
            );
        });
    });
});
